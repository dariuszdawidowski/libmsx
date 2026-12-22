import type { Clip, Cue } from './generator.js'
import { AudioProcessor, type ProcessorOptions } from './renderer.js'
import { TempoMap } from './time.js'
import type { Event } from './midi.js'
import type { ProjectData, MixerSettings } from './project.js'
import type { InstrumentDefinition } from './sfz.js'
import type { AudioSample } from './wav.js'

/** Prepared assets cross the worklet boundary once. Shared buffers remain shared within the clone. */
export interface LiveData {
  cues?: readonly Cue[]
  patterns?: Record<string, Clip>
  data: ProjectData
  midi?: { ppq: number; tracks: { events: Event[] }[] }
  instruments: ReadonlyMap<string, InstrumentDefinition>
  samples: Map<string, Map<string, AudioSample>>
  options: ProcessorOptions
}

export type Point = ReturnType<AudioProcessor['checkpoint']>
export type State = 'playing' | 'paused' | 'stopped' | 'ended'
export type Control = Pick<MixerSettings, 'gain' | 'pan' | 'mute' | 'solo'>
export type Command =
  | { type: 'schedule'; cues: readonly Cue[] }
  | { type: 'play' | 'seek'; point: Point }
  | { type: 'pause'; point?: Point }
  | { type: 'resume' | 'stop' | 'unloop' }
  | { type: 'loop'; point: Point; end: number }
  | { type: 'input'; id: string; grid?: number; event: Event; trigger: number; oneShot: boolean }
  | { type: 'mix'; id: string; settings: Control }

/** Rebuild class instances around structured-cloned sample data without file access. */
export function liveProcessor(plan: LiveData) {
  const { data, midi, instruments, samples, options } = plan
  const map =
    midi &&
    new TempoMap(
      midi.ppq,
      midi.tracks.flatMap((t) => t.events.filter((e) => e.type === 'setTempo' || e.type === 'timeSignature')),
    )
  return new AudioProcessor(
    {
      document: { data },
      patterns: plan.patterns,
      cues: plan.cues,
      midi: midi && map ? { tracks: midi.tracks, map } : undefined,
      instruments,
      sample: (id, region) => samples.get(id)!.get(region ?? '')!,
    },
    options,
    true,
  )
}

/** The sample clock lives here, independent of UI updates and timer throttling. */
export class LivePlayer {
  readonly processor: AudioProcessor
  state: State = 'stopped'
  wraps = 0
  private hits: { frame: number; command: Extract<Command, { type: 'input' }> }[] = []
  private start: Point
  private loop?: { point: Point; end: number }
  private left: Float32Array
  private right: Float32Array

  constructor(private plan: LiveData) {
    this.processor = liveProcessor(plan)
    this.start = this.processor.checkpoint(0)
    this.left = new Float32Array(this.processor.blockSize)
    this.right = new Float32Array(this.processor.blockSize)
  }

  /** Control messages take effect at the next render quantum. */
  command(c: Command) {
    const p = this.processor
    // Pending pad hits belong to the old timeline and must not survive a jump.
    if (c.type === 'play' || c.type === 'seek' || c.type === 'stop' || c.type === 'loop' || c.type === 'unloop')
      this.hits.length = 0
    switch (c.type) {
      case 'schedule':
        p.schedule(c.cues)
        break
      case 'play':
      case 'seek':
        p.restore(c.point)
        if (c.type === 'play') this.state = 'playing'
        else if (this.state === 'ended') this.state = 'paused'
        break
      case 'stop':
        p.restore(this.start)
        this.state = 'stopped'
        break
      case 'pause':
        // Restore a pending start in silence without leaking a quantum before pause.
        if (c.point) p.restore(c.point)
        if (c.point || this.state === 'playing') this.state = 'paused'
        break
      case 'resume':
        if (this.state === 'paused') this.state = 'playing'
        break
      case 'loop':
        this.loop = c
        break
      case 'unloop':
        this.loop = undefined
        break
      case 'input':
        if (c.grid && this.state === 'playing') {
          const frame = Math.min(
            p.nextGrid({ ticks: c.grid }),
            this.loop?.end ?? (p.endless ? Infinity : p.durationFrames),
          )
          if (!this.loop && !p.endless && frame === p.durationFrames) {
            p.input(c.id, c.event, c.trigger, c.oneShot)
            break
          }
          this.hits.push({ frame, command: c })
          this.hits.sort((a, b) => a.frame - b.frame)
        } else p.input(c.id, c.event, c.trigger, c.oneShot)
        break
      case 'mix': {
        const data = this.plan.data
        const strip =
          c.id === 'master'
            ? (data.master ??= {})
            : Object.hasOwn(data.track, c.id)
              ? data.track[c.id]
              : data.bus?.[c.id]
        if (strip) Object.assign(strip, c.settings)
        p.refresh(data)
        break
      }
    }
  }

  private wrap(point: Point) {
    this.processor.restore(point)
    this.wraps++
    // Only hits at the exclusive loop end remain. Play those on the first frame of the new pass.
    for (const hit of this.hits) hit.frame = point.frame
  }

  /** Split at exact loop and song boundaries, including multiple wraps within one quantum. */
  process(left: Float32Array, right: Float32Array) {
    const p = this.processor
    left.fill(0)
    right.fill(0)
    let offset = 0
    while (offset < left.length) {
      if (this.state !== 'playing') {
        if (offset === 0) p.audition(left, right)
        return
      }
      const end = this.loop?.end ?? (p.endless ? Infinity : p.durationFrames)
      if (p.position >= end) {
        if (!this.loop) {
          this.state = 'ended'
          return
        }
        this.wrap(this.loop.point)
      }
      while (this.hits.length && this.hits[0].frame <= p.position) {
        const c = this.hits.shift()!.command
        p.input(c.id, c.event, c.trigger, c.oneShot)
      }
      const boundary = this.hits[0]?.frame ?? end
      const count = Math.min(left.length - offset, p.blockSize, boundary - p.position)
      if (count <= 0) throw Error('Invalid loop interval')
      if (count === left.length) p.process(left, right, count)
      else {
        p.process(this.left, this.right, count)
        for (let i = 0; i < count; i++) {
          left[offset + i] = this.left[i]
          right[offset + i] = this.right[i]
        }
      }
      offset += count
      if (p.position === end) {
        if (this.loop) {
          this.wrap(this.loop.point)
        } else this.state = 'ended'
      }
    }
  }
}
