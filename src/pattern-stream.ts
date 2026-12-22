import { Performance } from './variation.js'
import { Generator, type Cue, type Clip, type Sequence } from './generator.js'
import type { TempoMap } from './time.js'
import type { Part, Sampler } from './sampler.js'

/** One bounded cursor per layer. Empty phrases still advance at their musical boundary. */
export class PatternStream {
  private performance: Performance
  private generator: Generator
  private clip!: Clip
  private slot = 0
  private index = 0
  private base = 0
  private length: number
  private serial = 0
  private span = 0
  frame = 0
  tick = 0

  constructor(
    readonly track: number,
    private part: Part,
    private channel: number | undefined,
    private map: TempoMap,
    private sampleRate: number,
    bank: Record<string, Clip>,
    sequence: Sequence,
    id: string,
    seed: number,
    cues: readonly Cue[] = [],
  ) {
    this.generator = new Generator({ sequence, bank, track: id, seed })
    this.generator.schedule({ cues })
    // A sparse take may keep only the highest source trigger plus its optional response.
    for (const clip of Object.values(bank)) this.span = Math.max(this.span, clip.events.length + 1)
    this.performance = new Performance(bank, sequence, id, seed, map.ppq)
    this.length = map.ppq * 4 * this.generator.bars
    this.select()
  }

  /** Future changes take effect when the next phrase is selected. */
  schedule(cues: readonly Cue[]) {
    this.generator.schedule({ cues })
  }

  private select() {
    this.base = this.slot * this.length
    const id = this.generator.pick({ bar: this.slot * this.generator.bars + 1 })
    this.clip = this.performance.select(
      id,
      this.slot,
      this.generator.active({ bar: this.slot * this.generator.bars + 1 }),
    )
    this.locate()
  }

  private locate() {
    const next = this.clip.events[this.index]
    this.tick = this.base + (next ? next.event.tick : this.length)
    this.frame = this.map.frameAt(this.tick, this.sampleRate)
  }

  /** Dispatch a single event or move through a phrase boundary without resetting DSP or voices. */
  advance(sampler: Sampler) {
    const item = this.clip.events[this.index]
    if (!item) {
      this.serial += this.span
      this.slot++
      this.index = 0
      this.select()
      return
    }
    const e = item.event
    if ('channel' in e && (this.channel === undefined || this.channel === e.channel))
      sampler.dispatch(this.part, e, item.trigger < 0 ? -1 : this.serial + item.trigger)
    this.index++
    this.locate()
  }

  /** Save scalar state only. The bank never crosses the message port on a seek. */
  capture() {
    return { slot: this.slot, index: this.index, serial: this.serial }
  }

  /** Reconstruct the same phrase from its absolute index and seed. */
  restore(point = { slot: 0, index: 0, serial: 0 }) {
    this.slot = point.slot
    this.index = point.index
    this.serial = point.serial
    this.select()
  }
}
