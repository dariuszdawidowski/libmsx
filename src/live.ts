import { AudioProcessor, type ProcessorOptions } from './renderer.js'
import { TempoMap } from './time.js'
import type { Event } from './midi.js'
import type { ProjectData, MixerSettings } from './project.js'
import type { InstrumentDefinition } from './sfz.js'
import type { AudioSample } from './wav.js'

/** Prepared assets cross the worklet boundary once. Shared buffers remain shared within the clone. */
export interface LiveData {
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
  | { type: 'play' | 'seek'; point: Point }
  | { type: 'pause'; point?: Point }
  | { type: 'resume' | 'stop' | 'unloop' }
  | { type: 'loop'; point: Point; end: number }
  | { type: 'input'; id: string; event: Event; trigger: number; oneShot: boolean }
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
    switch (c.type) {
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
        p.input(c.id, c.event, c.trigger, c.oneShot)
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
      const end = this.loop?.end ?? p.durationFrames
      if (p.position >= end) {
        if (!this.loop) {
          this.state = 'ended'
          return
        }
        p.restore(this.loop.point)
        this.wraps++
      }
      const count = Math.min(left.length - offset, p.blockSize, end - p.position)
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
          p.restore(this.loop.point)
          this.wraps++
        } else this.state = 'ended'
      }
    }
  }
}
