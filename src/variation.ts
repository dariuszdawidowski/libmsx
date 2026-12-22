import type { Clip, Sequence } from './generator.js'
import type { Event } from './midi.js'

/** One step per phrase, independent of how long the selected pattern is held. */
export type PhraseMode = 'original' | 'vary' | 'rest'

/** Optional changes to a performance. All timings are integer ticks at the project's PPQ. */
export interface Variation {
  /** Probability of keeping a note, default 1. */
  probability?: number
  /** Original velocity at or above which a note always plays with its original pitch. */
  protect?: number
  /** Maximum absolute attack velocity deviation. */
  velocity?: number
  /** Maximum early or late movement of a matched note pair. */
  timing?: number
  /** Chance of choosing a nearby harmony tone or borrowing a pitch from the same channel and bar. */
  melody?: number
  /** Chance of shifting an isolated note by one octave within low..high. */
  octave?: number
  low?: number
  high?: number
  /** Chance of a quieter response in the gap after an isolated note. */
  repeat?: number
  /** Distance between attacks. Defaults to a sixteenth note. */
  repeatTicks?: number
}

/** Validate the same controls for standalone selectors and project readers. */
export function validateVariation(sequence: Sequence, path: string) {
  const { cycle, variation: v } = sequence
  if (
    cycle !== undefined &&
    (!Array.isArray(cycle) || !cycle.length || cycle.some((mode) => !['original', 'vary', 'rest'].includes(mode)))
  )
    throw Error(path + '.cycle: expected a nonempty list of original, vary or rest')
  if (v === undefined) return
  if (!v || typeof v !== 'object' || Array.isArray(v) || v instanceof Date)
    throw Error(path + '.variation: expected a table')
  const bounds: Record<string, [number, number]> = {
    protect: [1, 127],
    velocity: [0, 126],
    timing: [0, 0xfffffff],
    low: [0, 127],
    high: [0, 127],
    repeatTicks: [1, 0xfffffff],
  }
  for (const [key, value] of Object.entries(v)) {
    const field = path + '.variation.' + key
    if (Object.hasOwn(bounds, key)) {
      const [min, max] = bounds[key]
      if (!Number.isSafeInteger(value) || value < min || value > max)
        throw Error(field + ': expected integer ' + min + '..' + max)
    } else if (
      !['probability', 'melody', 'octave', 'repeat'].includes(key) ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 1
    )
      throw Error(field + ': unsupported parameter or probability outside 0..1')
  }
  if ((v.low ?? 0) > (v.high ?? 127)) throw Error(path + '.variation.low: exceeds high')
}

type Entry = Clip['events'][number]
type KeyEvent = Extract<Event, { type: 'noteOn' | 'noteOff' }>
type KeyEntry = Entry & { event: KeyEvent }

function draw(seed: number, lane: number) {
  let x = seed + Math.imul(lane + 1, 0x9e3779b9)
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

function copy(entry: Entry): KeyEntry {
  return { trigger: entry.trigger, event: { ...entry.event } as KeyEvent }
}

/** Precompute safe timing windows and reusable event objects outside the audio callback. */
class Take {
  private notes: {
    on: KeyEntry
    off: KeyEntry
    echo: KeyEntry
    end: KeyEntry
    start: number
    stop: number
    early: number
    late: number
    next: number
    isolated: boolean
    mask: number
    pitches: number[]
    enabled: boolean
    answer: boolean
  }[] = []
  private output: Clip

  constructor(
    private source: Clip,
    private v: Variation,
    private ppq: number,
  ) {
    const events = source.events,
      length = source.bars * 4 * ppq
    this.output = { bars: source.bars, events: [] }
    const starts: number[] = []
    const pool = new Map<number, number[]>()
    let active = 0
    const single = new Set<number>()
    for (const [i, { event, trigger }] of events.entries()) {
      if (trigger < 0) continue
      if (event.type === 'noteOn' && event.velocity) {
        starts[trigger] = i
        if (!active) single.add(trigger)
        active++
        const key = Math.floor(event.tick / (4 * ppq)) * 16 + event.channel
        const pitches = pool.get(key) ?? []
        if (!pitches.includes(event.noteNumber)) pitches.push(event.noteNumber)
        pool.set(key, pitches)
      } else active--
    }
    for (const [i, item] of events.entries()) {
      const id = item.trigger
      if (id < 0 || starts[id] === i) continue
      const j = starts[id],
        on = copy(events[j]),
        off = copy(item)
      const start = on.event.tick,
        stop = off.event.tick
      const before = events[j - 1]?.event.tick ?? -start
      const next = events[i + 1]?.event.tick ?? length
      const isolated = single.has(id) && i === j + 1
      // Adjacent events share at most half the gap. This keeps FIFO releases, chords and CC ordering intact.
      const early = Math.min(
        start % (4 * ppq),
        Math.floor((start - before) / 2),
        Math.floor((stop - events[i - 1].event.tick) / 2),
      )
      const late = Math.min(
        4 * ppq - 1 - (start % (4 * ppq)),
        length - stop,
        Math.floor((next - stop) / 2),
        Math.floor((events[j + 1].event.tick - start) / 2),
      )
      const echo = copy(on),
        end = copy(off)
      echo.trigger = end.trigger = starts.length + id
      const key = Math.floor(start / (4 * ppq)) * 16 + on.event.channel
      const masks = source.harmony?.masks
      const mask = masks ? masks[Math.floor(start / (4 * ppq)) % masks.length] : 4095
      const pitches = masks
        ? []
        : pool.get(key)!.filter((n) => n !== on.event.noteNumber && n >= (v.low ?? 0) && n <= (v.high ?? 127))
      // Resolve candidates once, outside the audio callback. Keep leaps within a fourth.
      if (masks) {
        const n = on.event.noteNumber
        for (let p = Math.max(n - 5, v.low ?? 0); p <= Math.min(n + 5, v.high ?? 127); p++)
          if (p !== n && mask & (1 << (p % 12))) pitches.push(p)
      }
      this.notes[id] = {
        mask,
        on,
        off,
        echo,
        end,
        start,
        stop,
        early,
        late,
        next,
        isolated,
        pitches,
        enabled: false,
        answer: false,
      }
    }
  }

  /** Rebuild a phrase in source order without sorting or changing the source bank. */
  play(seed: number) {
    const v = this.v,
      out = this.output.events
    out.length = 0
    for (let i = 0; i < this.source.events.length; i++) {
      const item = this.source.events[i]
      if (item.trigger < 0) {
        out.push(item)
        continue
      }
      const note = this.notes[item.trigger]
      const e = item.event
      if (e.type === 'noteOn' && e.velocity) {
        const salt = seed ^ Math.imul(item.trigger + 1, 0x85ebca6b)
        const protectedNote = e.velocity >= (v.protect ?? 128)
        note.enabled = protectedNote || draw(salt, 0) < (v.probability ?? 1)
        if (!note.enabled) continue
        const timing = v.timing ?? 0
        const shift = Math.max(-note.early, Math.min(note.late, Math.floor(draw(salt, 1) * (2 * timing + 1)) - timing))
        const velocity = v.velocity ?? 0
        const on = note.on.event,
          off = note.off.event
        on.tick = note.start + shift
        off.tick = note.stop + shift
        on.velocity = Math.max(1, Math.min(127, e.velocity + Math.floor(draw(salt, 2) * (2 * velocity + 1)) - velocity))
        let pitch = e.noteNumber
        if (note.isolated && !protectedNote) {
          if (note.pitches.length && draw(salt, 3) < (v.melody ?? 0))
            pitch = note.pitches[Math.floor(draw(salt, 4) * note.pitches.length)]
          if (note.mask & (1 << (pitch % 12)) && draw(salt, 5) < (v.octave ?? 0)) {
            const delta = draw(salt, 6) < 0.5 ? 12 : -12
            const low = v.low ?? 0,
              high = v.high ?? 127
            if (pitch + delta >= low && pitch + delta <= high) pitch += delta
            else if (pitch - delta >= low && pitch - delta <= high) pitch -= delta
          }
        }
        on.noteNumber = off.noteNumber = pitch
        out.push(note.on)
        note.answer = false
        if (note.isolated && draw(salt, 7) < (v.repeat ?? 0)) {
          const tick = on.tick + (v.repeatTicks ?? Math.max(1, Math.round(this.ppq / 4)))
          const end = tick + Math.max(1, Math.round((note.stop - note.start) / 2))
          // Leave room for an early following attack and never spill into the next phrase.
          if (
            tick > off.tick &&
            Math.floor(tick / (4 * this.ppq)) === Math.floor(note.start / (4 * this.ppq)) &&
            end <= note.next - Math.min(timing, Math.floor((note.next - note.stop) / 2))
          ) {
            note.answer = true
            note.echo.event.tick = tick
            note.end.event.tick = end
            note.echo.event.noteNumber = note.end.event.noteNumber = pitch
            note.echo.event.velocity = Math.max(1, Math.round(on.velocity * 0.55))
          }
        }
      } else if (note.enabled) {
        out.push(note.off)
        if (note.answer) out.push(note.echo, note.end)
      }
    }
    return this.output
  }
}

/** A per-layer performance cache reused for every visit to a phrase, including backward seeks. */
export class Performance {
  private takes = new Map<string, Take>()
  private rest: Clip
  private hash: number
  private cycle?: PhraseMode[]

  constructor(
    private bank: Record<string, Clip>,
    sequence: Sequence,
    track: string,
    seed: number,
    ppq: number,
  ) {
    this.hash = seed
    for (let i = 0; i < track.length; i++) this.hash = Math.imul(this.hash ^ track.charCodeAt(i), 16777619)
    this.cycle = sequence.cycle?.slice()
    this.rest = { bars: bank[sequence.patterns[0]].bars, events: [] }
    if (sequence.variation)
      for (const id of new Set([...sequence.patterns, ...(sequence.fill ? [sequence.fill] : [])]))
        this.takes.set(id, new Take(bank[id], sequence.variation, ppq))
  }

  /** Resolve the arrangement step for a zero-based absolute phrase index. */
  mode(slot: number): PhraseMode {
    return this.cycle?.[slot % this.cycle.length] ?? (this.takes.size ? 'vary' : 'original')
  }

  /** Returned buffers are borrowed until the next call for this pattern. */
  select(id: string, slot: number, active = true) {
    if (!active) return this.rest
    const mode = this.mode(slot)
    if (mode === 'rest') return this.rest
    if (mode === 'original') return this.bank[id]
    return this.takes.get(id)?.play(this.hash ^ Math.imul(slot + 1, 0x27d4eb2d)) ?? this.bank[id]
  }
}
