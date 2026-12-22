import { PatternStream } from './pattern-stream.js'
import type { Cue, Clip as PatternClip } from './generator.js'
import { checkPanLaw, monoGain, type PanLaw } from './pan.js'
import type { Event, MidiFile } from './midi.js'
import { integer, type TimePosition, type TempoMap } from './time.js'
import type { ProjectDocument } from './project.js'
import { Mixer, type Strip } from './mixer.js'
import { Sampler, Part, Zone } from './sampler.js'
import type { InstrumentDefinition } from './sfz.js'
import type { AudioSample } from './wav.js'

/** Audio defaults shared by engine creation and offline rendering. */
export interface AudioOptions {
  /** Output rate in Hz. Defaults to 44100. */
  sampleRate?: number
  /** Maximum frames per process call. Defaults to 256. */
  blockSize?: number
  /** Maximum active sampler voices across the mix. Defaults to 128. */
  polyphony?: number
  /** Unsigned 32-bit seed for reproducible region selection. Defaults to zero. */
  seed?: number
  /** Center attenuation for mono sources. Defaults to the −3 dB equal-power curve. */
  panLaw?: PanLaw
}

/** Overrides for one independent processor snapshot. */
export interface ProcessorOptions extends AudioOptions {
  /** Set to false to skip every insert without changing the mixer or project. */
  effects?: boolean
  /** Enable bus and master inserts. Defaults to true for mixes and false for stems. */
  sharedEffects?: boolean
  /** Optional track IDs to include, subject to project mute and solo settings. */
  tracks?: string[]
}

/** An inclusive start and exclusive end on the project timeline. Omitting both renders the full timeline. */
export interface RenderOptions extends ProcessorOptions {
  start?: TimePosition
  end?: TimePosition
  /** Additional seconds to process beyond the end, including any events in the extension. */
  tailSeconds?: number
}

/** Validates audio limits and fills omitted options before allocating processing buffers. */
export function audioSettings(options: AudioOptions) {
  return {
    sampleRate: integer(options.sampleRate ?? 44100, 'sampleRate', 1, 384000),
    blockSize: integer(options.blockSize ?? 256, 'blockSize', 1, 65536),
    polyphony: integer(options.polyphony ?? 128, 'polyphony', 1, 4096),
    panLaw: checkPanLaw(options.panLaw ?? -3, 'panLaw'),
    seed: integer(options.seed ?? 0, 'seed', 0, 0xffffffff),
  }
}

interface Source {
  cues?: readonly Cue[]
  patterns?: Record<string, PatternClip>
  document: Pick<ProjectDocument, 'data'>
  midi?: Pick<MidiFile, 'map'> & { tracks: { events: Event[] }[] }
  instruments: ReadonlyMap<string, InstrumentDefinition>
  sample: (track: string, region?: string) => AudioSample
}

interface Scheduled {
  event: Event
  frame: number
  part: Part
  track: number
  trigger: number
}

interface Clip {
  gain: number
  sample: AudioSample
  start: number
  end: number
  strip: Strip
}

/** Forward-only stereo PCM processor with private scheduling, sampler and mixer state. */
export class AudioProcessor {
  readonly sampleRate: number
  readonly blockSize: number
  /** Finite arrangement or generated preview length in frames, before any render tail. */
  readonly durationFrames: number
  /** Tempo snapshot shared by the scheduling and transport clocks. */
  readonly map?: TempoMap
  /** Generated timelines run beyond their finite preview until explicitly stopped. */
  readonly endless: boolean
  private streams: PatternStream[] = []
  private queue: Scheduled[] = []
  private clips: Clip[] = []
  private cursor = 0
  private frame = 0
  private mixer: Mixer
  private sampler: Sampler
  private parts: Part[] = []
  private byTrack = new Map<string, Part>()
  private initial?: ReturnType<Sampler['capture']>

  /** Longest insert delay in frames, excluding device and block delivery time. */
  get latencyFrames() {
    return this.mixer.latencyFrames
  }

  /** Absolute output frame at which the next block starts. */
  get position() {
    return this.frame
  }

  /** Cumulative voice replacements caused by the polyphony limit. */
  get stolenVoices() {
    return this.sampler.stolen
  }

  /** Returns the reused post-fader meter for the last block of a strip, defaulting to master. */
  meter(id = 'master') {
    const strip = this.mixer.strips.get(id)
    if (!strip) throw Error('Unknown mixer strip ' + id)
    return strip.meter
  }

  /** Prepares all regions and orders events by frame, tick and MIDI track before processing starts. */
  constructor(source: Source, options: ProcessorOptions, live = false) {
    const { document, midi } = source
    const data = document.data
    const { sampleRate, blockSize, polyphony, seed, panLaw } = audioSettings(options)
    this.sampleRate = sampleRate
    this.blockSize = blockSize
    this.map = midi?.map
    this.endless = !!Object.keys(data.generator ?? {}).length
    for (const id of options.tracks ?? []) if (!Object.hasOwn(data.track, id)) throw Error('Unknown track ' + id)
    this.mixer = new Mixer(
      data,
      blockSize,
      sampleRate,
      options.effects ?? true,
      (time) => this.at(time),
      options.tracks,
      options.sharedEffects,
    )
    this.sampler = new Sampler(polyphony)
    let duration = 0
    for (const t of midi?.tracks ?? [])
      for (const event of t.events) duration = Math.max(duration, this.at({ ticks: event.tick }))
    for (const [id, t] of Object.entries(data.track)) {
      const strip = this.mixer.strips.get(id)!
      if (t.audio !== undefined) {
        const sample = source.sample(id),
          start = t.start ? this.at(t.start) : 0,
          end = start + Math.ceil((sample.frameCount * sampleRate) / sample.sampleRate)
        if (live || !strip.settings.mute)
          this.clips.push({
            sample,
            strip,
            start,
            end,
            gain: sample.channels.length === 1 ? monoGain(0, panLaw) : 1,
          })
        duration = Math.max(duration, end)
        continue
      }
      if (!live && strip.settings.mute) continue
      const track = midi?.tracks[t.midi],
        definition = source.instruments.get(id)
      if (!track || !definition) throw Error('Missing MIDI or instrument for ' + id)
      const part = new Part(strip, id, seed)
      this.parts.push(part)
      this.byTrack.set(id, part)
      for (const region of definition.regions) {
        const zone = new Zone(region, source.sample(id, region.sample), sampleRate, panLaw)
        part.zones.push(zone)
        for (let key = region.lokey; key <= region.hikey; key++) part.keys[key].push(zone)
      }
      if (data.generator && Object.hasOwn(data.generator, id)) {
        if (!source.patterns || !this.map) throw Error('Missing prepared pattern bank')
        this.streams.push(
          new PatternStream(
            t.midi,
            part,
            t.channel,
            this.map,
            sampleRate,
            source.patterns,
            data.generator[id],
            id,
            seed,
            source.cues,
          ),
        )
        continue
      }
      for (const event of track.events) {
        if (!('channel' in event) || (t.channel !== undefined && event.channel !== t.channel)) continue
        if (!['noteOn', 'noteOff', 'controller', 'pitchBend'].includes(event.type)) continue
        this.queue.push({
          event: { ...event },
          frame: this.at({ ticks: event.tick }),
          part,
          track: t.midi,
          trigger: -1,
        })
      }
    }
    if (live) this.initial = this.sampler.capture(this.parts)
    if (this.endless) duration = this.at({ bar: (data.project.bars ?? 16) + 1 })
    this.durationFrames = integer(duration, 'duration')
    this.queue.sort((a, b) => a.frame - b.frame || a.event.tick - b.event.tick || a.track - b.track)
    // Pair overlapping notes FIFO once, independently of voice stealing or sample length.
    const pending = new Map<Part, Map<number, number[]>>()
    for (const [i, item] of this.queue.entries()) {
      const { event: e, part } = item
      if (e.type !== 'noteOn' && e.type !== 'noteOff') continue
      const notes = pending.get(part) ?? new Map<number, number[]>()
      pending.set(part, notes)
      const key = e.channel * 128 + e.noteNumber,
        ids = notes.get(key) ?? []
      if (e.type === 'noteOn' && e.velocity) {
        item.trigger = i
        ids.push(i)
        notes.set(key, ids)
      } else item.trigger = ids.shift() ?? -1
    }
  }

  /** Replace the future group schedule without rebuilding the sampler. */
  schedule(cues: readonly Cue[]) {
    for (const stream of this.streams) stream.schedule(cues)
  }

  /** Prepare a fast seek on the control thread, preserving MIDI and sample state without rendering the prefix. */
  checkpoint(frame: number) {
    if (!this.initial) throw Error('Checkpoints require a live processor')
    integer(frame, 'frame', 0, this.endless ? Number.MAX_SAFE_INTEGER : this.durationFrames)
    this.sampler.restore(this.parts, this.initial)
    this.cursor = 0
    for (const stream of this.streams) stream.restore()
    this.dispatch(0, frame, true)
    return {
      frame,
      cursor: this.cursor,
      streams: this.streams.map((s) => s.capture()),
      sampler: this.sampler.capture(this.parts),
    }
  }

  /** Restore prepared state at a discontinuity. Insert histories restart at the new position. */
  restore(point: ReturnType<AudioProcessor['checkpoint']>) {
    this.frame = point.frame
    this.cursor = point.cursor
    for (let i = 0; i < this.streams.length; i++) this.streams[i].restore(point.streams[i])
    this.sampler.restore(this.parts, point.sampler)
    this.mixer.reset()
  }

  /** Apply fader, mute and solo updates without rebuilding the event schedule. */
  refresh(data: ProjectDocument['data']) {
    this.mixer.refresh(data)
  }

  /** Dispatch a live key independently of scheduled MIDI trigger IDs. */
  input(id: string, event: Event, trigger: number, oneShot = false) {
    const part = this.byTrack.get(id)
    if (part) this.sampler.dispatch(part, event, trigger, oneShot)
  }

  /** Render pad voices while stopped without advancing the backing track. */
  audition(left: Float32Array, right: Float32Array) {
    if (!this.sampler.activeInput) return
    const frames = Math.min(this.blockSize, left.length)
    this.mixer.clear(frames)
    this.sampler.process(0, frames, true)
    this.mixer.finish(left, right, frames, this.frame)
  }

  /** First playable grid line at or after the render head, mapped through the complete tempo map. */
  nextGrid({ ticks }: { ticks: number }) {
    const step = integer(ticks, 'grid', 1)
    if (!this.map) throw Error('Input quantization requires MIDI')
    const current = this.map.time({ frames: this.frame, sampleRate: this.sampleRate }).ticks
    const base = Math.floor(current / step) * step
    const candidate = this.at({ ticks: base })
    return candidate >= this.frame ? candidate : this.at({ ticks: base + step })
  }

  /** Resolves an absolute frame. Only musical positions require a MIDI map. */
  at(time: TimePosition) {
    // Physical audio positions must never pass through a MIDI tick grid.
    if ('ticks' in time || 'bar' in time) {
      if (!this.map) throw Error('Musical positions require MIDI')
      return this.map.time(time, { sampleRate: this.sampleRate }).frames
    }
    const seconds =
      'frames' in time
        ? integer(time.frames, 'frames') / integer(time.sampleRate, 'sampleRate', 1)
        : 'milliseconds' in time
          ? time.milliseconds / 1000
          : time.seconds
    if (seconds < 0 || !Number.isFinite(seconds)) throw RangeError('Invalid time')
    return integer(Math.round(seconds * this.sampleRate), 'frame')
  }

  /** Merge finite MIDI and independent phrase cursors in absolute time for playback and silent seek. */
  private dispatch(start: number, end: number, silent: boolean) {
    let pos = start
    while (true) {
      const fixed = this.queue[this.cursor]
      let stream: PatternStream | undefined
      let tick = fixed?.event.tick ?? Infinity,
        track = fixed?.track ?? Infinity
      for (const s of this.streams) {
        if (s.tick < tick || (s.tick === tick && s.track < track)) {
          stream = s
          tick = s.tick
          track = s.track
        }
      }
      const next = stream?.frame ?? fixed?.frame ?? Infinity
      const limit = Math.min(next, end)
      if (limit > pos) {
        if (silent) this.sampler.advance(limit - pos)
        else this.sampler.process(pos - start, limit - start)
        pos = limit
      }
      if (next >= end) break
      if (stream) stream.advance(this.sampler)
      else {
        this.sampler.dispatch(fixed.part, fixed.event, fixed.trigger)
        this.cursor++
      }
    }
  }

  /** Replaces the first requested frames of two non-overlapping buffers and advances the clock by that count. */
  process(left: Float32Array, right: Float32Array, frames: number) {
    integer(frames, 'frames', 1, this.blockSize)
    if (
      (left.buffer === right.buffer &&
        Math.abs(left.byteOffset - right.byteOffset) < frames * Float32Array.BYTES_PER_ELEMENT) ||
      left.length < frames ||
      right.length < frames
    )
      throw RangeError('Expected two separate PCM buffers of sufficient length')
    this.mixer.clear(frames)
    const end = this.frame + frames
    this.dispatch(this.frame, end, false)
    for (const clip of this.clips) {
      const { start, sample, strip, gain } = clip
      const a = sample.channels[0],
        b = sample.channels[1] ?? a
      const stop = Math.min(end, clip.end)
      for (let frame = Math.max(start, this.frame); frame < stop; frame++) {
        const pos = ((frame - start) * sample.sampleRate) / this.sampleRate,
          j = Math.floor(pos),
          k = Math.min(j + 1, a.length - 1)
        const i = frame - this.frame
        strip.left[i] += gain * (a[j] + (a[k] - a[j]) * (pos - j))
        strip.right[i] += gain * (b[j] + (b[k] - b[j]) * (pos - j))
      }
    }
    this.mixer.finish(left, right, frames, this.frame)
    this.frame = end
  }
}
