import { amount, edit, order, pairs, select, type Selection, type Groove } from './edit.js'
export type { Selection, Groove }
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file'
import { read, write, type FileOptions } from './resources.js'
import { TempoMap, integer, type TimePosition } from './time.js'
export { TempoMap, type TimePosition }

type Absolute<T> = T extends MidiEvent ? Omit<T, 'deltaTime'> & { tick: number } : never

/** A MIDI event with an absolute tick instead of a delta from the previous event. */
export type Event = Absolute<MidiEvent>

/** A matched MIDI note. Channel is zero-based and start and duration use the source PPQ. */
export interface Note {
  note: number
  velocity: number
  channel: number
  startTick: number
  durationTicks: number
  releaseVelocity: number
}

/** Ordered MIDI events. Keep absolute ticks nondecreasing when editing the array directly. */
export class MidiTrack {
  /** Uses the supplied event array in place, preserving order at equal ticks. */
  constructor(public events: Event[] = []) {}

  /** Text of the first track-name event, if present. */
  get name() {
    return this.events.find((e) => e.type === 'trackName')?.text
  }

  /** Builds a detached note view by matching releases FIFO per channel and pitch. Unpaired events stay in the track. */
  get notes() {
    return pairs(this.events).map(({ note }) => note)
  }

  /** Change matched notes together. Omitted fields keep their values. */
  update({
    range,
    note,
    velocity,
    channel,
    start,
    duration,
    releaseVelocity,
  }: {
    range?: Selection
    note?: number
    velocity?: number
    channel?: number
    start?: { ticks: number }
    duration?: { ticks: number }
    releaseVelocity?: number
  }) {
    return edit(this.events, range, (n) => ({
      note: note ?? n.note,
      velocity: velocity ?? n.velocity,
      channel: channel ?? n.channel,
      startTick: start?.ticks ?? n.startTick,
      durationTicks: duration ? integer(duration.ticks, 'duration', 1) : n.durationTicks,
      releaseVelocity: releaseVelocity ?? n.releaseVelocity,
    }))
  }

  /** Delete both events of every matching note. An explicit empty range selects all notes. */
  remove({ range }: { range: Selection }) {
    if (!range) throw TypeError('Expected range')
    return edit(this.events, range, () => null)
  }

  /** Shift selected pitches by signed semitones, rejecting out-of-range results. */
  transpose({ semitones, range }: { semitones: number; range?: Selection }) {
    integer(semitones, 'semitones', -127, 127)
    return edit(this.events, range, (n) => ({ ...n, note: n.note + semitones }))
  }

  /** Move both ends of each note by a signed tick offset. */
  shift({ ticks, range }: { ticks: number; range?: Selection }) {
    integer(ticks, 'ticks', -Number.MAX_SAFE_INTEGER)
    return edit(this.events, range, (n) => ({ ...n, startTick: n.startTick + ticks }))
  }

  /** Move onsets toward the nearest grid line, with ties going forward. Strength defaults to one. */
  quantize({ grid, strength = 1, range }: { grid: { ticks: number }; strength?: number; range?: Selection }) {
    const step = integer(grid.ticks, 'grid', 1)
    amount(strength)
    return edit(this.events, range, (n) => ({
      ...n,
      startTick: Math.round(n.startTick + (Math.round(n.startTick / step) * step - n.startTick) * strength),
    }))
  }

  /** Delay alternating subdivisions while retaining each note's original deviation. Ratio 0.5 is straight. */
  swing({ grid, ratio, range }: { grid: { ticks: number }; ratio: number; range?: Selection }) {
    const step = integer(grid.ticks, 'grid', 1)
    amount(ratio, 0.5, 0.75)
    return edit(this.events, range, (n) => ({
      ...n,
      startTick: n.startTick + (Math.round(n.startTick / step) % 2) * Math.round(step * (2 * ratio - 1)),
    }))
  }

  /** Apply reproducible uniform jitter up to ±ticks and ±velocity, clamping at zero time and MIDI limits. */
  humanize({
    ticks = 0,
    velocity = 0,
    seed = 0,
    range,
  }: {
    ticks?: number
    velocity?: number
    seed?: number
    range?: Selection
  }) {
    integer(ticks, 'ticks', 0, 0x7fffffff)
    integer(velocity, 'velocity', 0, 126)
    let state = integer(seed, 'seed', 0, 0xffffffff)
    const jitter = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return Math.floor((state / 0x100000000) * (2 * limit + 1)) - limit
    }
    return edit(this.events, range, (n) => ({
      ...n,
      startTick: Math.max(0, n.startTick + jitter(ticks)),
      velocity: Math.max(1, Math.min(127, n.velocity + jitter(velocity))),
    }))
  }

  /** Average timing deviations by repeating grid slot, anchored at tick zero. Empty slots are straight. */
  extractGroove({ grid, steps, range }: { grid: { ticks: number }; steps: number; range?: Selection }): Groove {
    const step = integer(grid.ticks, 'grid', 1)
    integer(steps, 'steps', 1, 65536)
    const sums = new Float64Array(steps),
      counts = new Uint32Array(steps)
    for (const { note } of select(this.events, range)) {
      const index = Math.round(note.startTick / step),
        slot = index % steps
      sums[slot] += note.startTick - index * step
      counts[slot]++
    }
    return { offsets: Array.from(sums, (sum, i) => (counts[i] ? sum / counts[i] / step : 0)) }
  }

  /** Blend onsets toward a repeating groove at any target PPQ. */
  applyGroove({
    grid,
    groove,
    strength = 1,
    range,
  }: {
    grid: { ticks: number }
    groove: Groove
    strength?: number
    range?: Selection
  }) {
    const step = integer(grid.ticks, 'grid', 1)
    amount(strength)
    integer(groove.offsets.length, 'steps', 1, 65536)
    for (const offset of groove.offsets) amount(offset, -0.5, 0.5)
    return edit(this.events, range, (n) => {
      const index = Math.round(n.startTick / step)
      const target = (index + groove.offsets[index % groove.offsets.length]) * step
      return { ...n, startTick: Math.max(0, Math.round(n.startTick + (target - n.startTick) * strength)) }
    })
  }

  /** Inserts a note pair at exact ticks, extending any earlier end-of-track marker. */
  add({
    note,
    velocity,
    channel = 0,
    start,
    duration,
  }: {
    note: number
    velocity: number
    channel?: number
    start: { ticks: number }
    duration: { ticks: number }
  }) {
    integer(note, 'note', 0, 127)
    integer(velocity, 'velocity', 1, 127)
    integer(channel, 'channel', 0, 15)
    const tick = integer(start.ticks, 'start'),
      end = integer(tick + integer(duration.ticks, 'duration', 1), 'end')
    for (const e of this.events) if (e.type === 'endOfTrack') e.tick = Math.max(end, e.tick)
    this.events.push(
      { type: 'noteOn', tick, noteNumber: note, velocity, channel },
      {
        type: 'noteOff',
        tick: end,
        noteNumber: note,
        velocity: 0,
        channel,
      },
    )
    order(this.events)
  }
}

/** A Type 0 or Type 1 Standard MIDI File with its original quarter-note resolution. */
export class MidiFile {
  readonly format: 0 | 1
  /** Ticks per quarter note, from 1 to 32767. */
  readonly ppq: number
  /** Zero-based SMF tracks, including any conductor track. */
  readonly tracks: MidiTrack[]

  /** Creates a Type 1 file at 960 PPQ by default. An explicit BPM inserts a tempo event on track zero. */
  constructor({
    format = 1,
    ppq = 960,
    tracks = [new MidiTrack()],
    bpm,
  }: {
    format?: 0 | 1
    ppq?: number
    tracks?: MidiTrack[]
    bpm?: number
  } = {}) {
    this.format = format
    this.ppq = integer(ppq, 'ppq', 1, 32767)
    this.tracks = tracks
    this.check()
    if (bpm !== undefined)
      this.tracks[0].events.unshift({
        type: 'setTempo',
        tick: 0,
        microsecondsPerBeat: integer(Math.round(6e7 / bpm), 'tempo', 1, 0xffffff),
      })
  }

  private check() {
    integer(this.format, 'format', 0, 1)
    integer(this.tracks.length, 'track count', 1, this.format === 0 ? 1 : 65535)
  }

  /** Builds a tempo and meter snapshot. Reuse it for repeated queries until the events change. */
  get map() {
    return new TempoMap(
      this.ppq,
      this.tracks.flatMap((track) => track.events.filter((e) => e.type === 'setTempo' || e.type === 'timeSignature')),
    )
  }

  /** Converts a position using the current tempo and meter events from all tracks. */
  time(position: TimePosition, options?: { sampleRate: number }) {
    return this.map.time(position, options)
  }

  /** Reads a complete Standard MIDI File using the selected provider. */
  static load(options: FileOptions) {
    return read(options, MidiFile.parse)
  }

  /** Reads PPQ-based MIDI without quantization. Rejects Type 2 and SMPTE division. */
  static parse(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes.length < 14 || view.getUint32(0) !== 0x4d546864 || view.getUint32(4) < 6)
      throw Error('Invalid MIDI header')
    let offset = 8 + view.getUint32(4)
    for (let i = 0; i < view.getUint16(10); i++) {
      if (offset + 8 > bytes.length || view.getUint32(offset) !== 0x4d54726b) throw Error('Missing MIDI track ' + i)
      offset += 8 + view.getUint32(offset + 4)
      if (offset > bytes.length) throw Error('Truncated MIDI track ' + i)
    }
    const { header, tracks } = parseMidi(bytes)
    if (header.format === 2 || !header.ticksPerBeat) throw Error('Only MIDI Type 0/1 with PPQ timing is supported')
    const file = new MidiFile({
      format: header.format,
      ppq: header.ticksPerBeat,
      tracks: tracks.map((events) => {
        let tick = 0
        if (events.at(-1)?.type !== 'endOfTrack') throw Error('Missing endOfTrack')
        return new MidiTrack(
          events.map(({ deltaTime, ...e }) => ({
            ...e,
            tick: integer((tick += integer(deltaTime, 'delta', 0, 0xfffffff)), 'tick'),
          })),
        )
      }),
    })
    void file.map
    return file
  }

  /** Derives delta times from the ordered events and adds missing final end-of-track markers. */
  encode() {
    this.check()
    const tracks = this.tracks.map((track) => {
      let last = 0
      const events: MidiEvent[] = track.events.map(({ tick, ...e }) => {
        const deltaTime = integer(tick - last, 'delta', 0, 0xfffffff)
        last = tick
        return { ...e, deltaTime }
      })
      if (events.at(-1)?.type !== 'endOfTrack') events.push({ type: 'endOfTrack', deltaTime: 0 })
      return events
    })
    return Uint8Array.from(
      writeMidi({
        header: {
          format: this.format,
          numTracks: tracks.length,
          ticksPerBeat: this.ppq,
        },
        tracks,
      }),
    )
  }

  /** Exports MIDI bytes without changing the enclosing project reference. */
  save(options: FileOptions) {
    return write(options, this.encode())
  }
}
