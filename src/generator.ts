import { compileHarmony, type Harmony, type HarmonyPlan } from './harmony.js'
export { compileHarmony, pitches, type Harmony, type HarmonyPlan } from './harmony.js'
import { Performance, validateVariation, type Variation, type PhraseMode } from './variation.js'
export type { Variation, PhraseMode }
import { integer } from './time.js'
import type { Event, MidiFile } from './midi.js'

/** One 4/4 excerpt. Omit midi to read the project SMF. Source tracks are zero-based, bars one-based. */
export interface Pattern {
  /** Optional project harmony ID. */
  harmony?: string
  midi?: string
  track: number
  startBar?: number
  bars: number
}

/** One complete group setting effective from a one-based phrase boundary. */
export interface Cue {
  group: string
  bar: number
  section: number | 'auto'
  intensity: number
}

/** One independently repeating layer, keyed by its destination project track ID. */
export interface Sequence {
  patterns: string[]
  /** Enter this shuffle layer at or above the given intensity, default zero. */
  minIntensity?: number
  /** Repeating performance steps, one per phrase even while holding a selection. */
  cycle?: PhraseMode[]
  variation?: Variation
  /** Relative weights opt into seeded selection. Without weights, play the list in order. */
  weights?: number[]
  /** Layers with the same shuffle name play matching phrase indices once per round. */
  shuffle?: string
  /** Hold each choice for this many bars. Defaults to the pattern length. */
  changeEvery?: number
  /** Substitute this pattern at the end of each fillEvery-bar interval. */
  fill?: string
  fillEvery?: number
}

/** A detached performance. Generator ticks are phrase-relative and Song ticks are absolute. */
export interface Phrase {
  id: string
  startBar: number
  bars: number
  mode: PhraseMode
  events: Event[]
  /** Symbol at the inspected bar, absent for scale-only and unguided phrases. */
  chord: string | undefined
}

/** Prepared relative events and FIFO note IDs. No audio resources are needed for sequencing. */
export interface Clip {
  harmony?: HarmonyPlan
  bars: number
  events: { event: Event; trigger: number }[]
}

/** This sequencer currently uses fixed four-quarter bars. Tempo changes are independent of meter. */
export function checkMeter(midi: MidiFile) {
  for (const track of midi.tracks)
    for (const event of track.events) {
      if (event.type === 'timeSignature' && (event.numerator !== 4 || event.denominator !== 4))
        throw Error('Pattern sequencing requires 4/4 meter')
    }
}

/** Extract a phrase on a common timebase. Never round an onset or a release to a coarser PPQ. */
export function extractPattern({
  midi,
  pattern,
  harmony,
  ppq = midi.ppq,
}: {
  midi: MidiFile
  pattern: Pattern
  harmony?: Harmony
  ppq?: number
}): Clip {
  integer(ppq, 'ppq', 1, 32767)
  checkMeter(midi)
  const track = midi.tracks[integer(pattern.track, 'track')]
  if (!track) throw Error('Missing MIDI track ' + pattern.track)
  const bars = integer(pattern.bars, 'bars', 1, 1024)
  const start = (integer(pattern.startBar ?? 1, 'startBar', 1, 1000000) - 1) * 4 * midi.ppq
  const clip = phrase(track.events, start, bars, midi.ppq, ppq)
  if (pattern.harmony && !harmony) throw Error('Missing harmony ' + pattern.harmony)
  if (harmony) {
    clip.harmony = compileHarmony(harmony)
    if (bars % clip.harmony.masks.length) throw Error('Harmony must divide pattern length')
  }
  return clip
}

/** Clip channel events to a phrase, also used to finish a partial final phrase during MIDI export. */
export function phrase(source: Event[], start: number, bars: number, sourcePPQ: number, ppq = sourcePPQ): Clip {
  const stop = start + bars * 4 * sourcePPQ
  const length = bars * 4 * ppq
  const events: Clip['events'] = []
  const active = new Map<number, number[]>()
  const prior = new Map<number, number>()
  const pedal = new Set<number>(),
    bend = new Set<number>()
  let next = 0
  for (const e of source) {
    if (e.tick > stop) break
    if (!('channel' in e)) continue
    const release = e.type === 'noteOff' || (e.type === 'noteOn' && !e.velocity)
    // An earlier held key can release inside this excerpt, before another key of the same pitch.
    if (e.type === 'noteOn' || e.type === 'noteOff') {
      const key = e.channel * 128 + e.noteNumber
      const count = prior.get(key) ?? 0
      if (e.tick < start && !release) prior.set(key, count + 1)
      if (release && count) {
        prior.set(key, count - 1)
        continue
      }
    }
    if (e.tick < start || (e.tick === stop && !release)) continue
    const scaled = ((e.tick - start) * ppq) / sourcePPQ
    if (!Number.isSafeInteger(scaled)) throw Error('Project PPQ cannot represent source tick ' + e.tick + ' exactly')
    const event = { ...e, tick: scaled }
    let trigger = -1
    if (event.type === 'noteOn' || event.type === 'noteOff') {
      const key = event.channel * 128 + event.noteNumber
      const queue = active.get(key) ?? []
      if (event.type === 'noteOn' && event.velocity) {
        trigger = next++
        queue.push(trigger)
        active.set(key, queue)
      } else {
        trigger = queue.shift() ?? -1
        if (trigger < 0) continue
      }
    }
    if (event.type === 'controller' && event.controllerType === 64) {
      if (event.value >= 64) pedal.add(event.channel)
      else pedal.delete(event.channel)
    }
    if (event.type === 'pitchBend') {
      if (event.value) bend.add(event.channel)
      else bend.delete(event.channel)
    }
    events.push({ event, trigger })
  }
  // Release notes crossing the half-open boundary before the following phrase attacks.
  for (const [key, queue] of active)
    for (const trigger of queue)
      events.push({
        event: { type: 'noteOff', tick: length, channel: key >> 7, noteNumber: key % 128, velocity: 0 },
        trigger,
      })
  for (const channel of pedal)
    events.push({ event: { type: 'controller', tick: length, channel, controllerType: 64, value: 0 }, trigger: -1 })
  for (const channel of bend)
    events.push({ event: { type: 'pitchBend', tick: length, channel, value: 0 }, trigger: -1 })
  return { bars, events }
}

/** Validate a pattern sequence against the available phrase lengths. */
export function validateSequence(s: Sequence, bank: Record<string, { bars: number }>, path: string) {
  validateVariation(s, path)
  if (
    s.minIntensity !== undefined &&
    (!s.shuffle || !Number.isFinite(s.minIntensity) || s.minIntensity < 0 || s.minIntensity > 1)
  )
    throw Error(path + '.minIntensity requires shuffle and a value in 0..1')
  if (!Array.isArray(s.patterns) || !s.patterns.length) throw Error(path + '.patterns: expected a nonempty array')
  if (s.shuffle !== undefined) {
    if (typeof s.shuffle !== 'string' || !s.shuffle.trim()) throw Error(path + '.shuffle: expected group name')
    if (s.weights !== undefined || s.fill !== undefined || s.fillEvery !== undefined)
      throw Error(path + '.shuffle: incompatible with weights or fills')
  }
  const ids = s.fill === undefined ? s.patterns : [...s.patterns, s.fill]
  for (const id of ids)
    if (typeof id !== 'string' || !Object.hasOwn(bank, id)) throw Error(path + '.patterns: unknown pattern ' + id)
  const length = integer(bank[s.patterns[0]].bars, path + '.bars', 1, 1024)
  if (ids.some((id) => bank[id].bars !== length)) throw Error(path + ': patterns must have equal bar lengths')
  if (
    s.weights !== undefined &&
    (!Array.isArray(s.weights) ||
      s.weights.length !== s.patterns.length ||
      s.weights.some((w) => !Number.isFinite(w) || w < 0) ||
      !Number.isFinite(s.weights.reduce((a, b) => a + b, 0)) ||
      !s.weights.some((w) => w > 0))
  )
    throw Error(path + '.weights: expected one nonnegative weight per pattern and a positive sum')
  if ((s.fill === undefined) !== (s.fillEvery === undefined))
    throw Error(path + ': fill and fillEvery must be supplied together')
  for (const key of ['changeEvery', 'fillEvery'] as const) {
    const n = s[key]
    if (n !== undefined && integer(n, path + '.' + key, 1) % length)
      throw Error(path + '.' + key + ': expected a multiple of ' + length)
  }
  return length
}

/** Random-access phrase selection. Choices depend on the layer, seed, absolute phrase index and group cues. */
export class Generator {
  readonly bars: number
  private hash: number
  private track: string
  private seed: number
  private total: number
  private order: number[]
  private round = -1
  private sequence: Sequence
  private timeline: readonly Cue[] = []

  /** Use the sorted cues for this layer's shuffle group. */
  schedule({ cues }: { cues: readonly Cue[] }) {
    const timeline: Cue[] = []
    for (const cue of cues) {
      if (cue.group !== this.sequence.shuffle) continue
      if ((integer(cue.bar, 'cue.bar', 1) - 1) % this.bars) throw Error('Expected a phrase boundary')
      if (cue.bar <= (timeline.at(-1)?.bar ?? 0)) throw Error('Expected strictly increasing cue bars')
      if (cue.section !== 'auto') integer(cue.section, 'cue.section', 1, this.sequence.patterns.length)
      if (!Number.isFinite(cue.intensity) || cue.intensity < 0 || cue.intensity > 1)
        throw Error('Expected cue intensity in 0..1')
      timeline.push({ ...cue })
    }
    this.timeline = timeline
  }

  private cue(bar: number) {
    let lo = 0,
      hi = this.timeline.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (this.timeline[mid].bar <= bar) lo = mid + 1
      else hi = mid
    }
    return this.timeline[lo - 1]
  }

  /** Whether the layer passes the intensity threshold at this bar. */
  active({ bar }: { bar: number }) {
    integer(bar, 'bar', 1)
    return (this.cue(bar)?.intensity ?? 1) >= (this.sequence.minIntensity ?? 0)
  }

  constructor({
    sequence,
    bank,
    track,
    seed = 0,
  }: {
    sequence: Sequence
    bank: Record<string, { bars: number }>
    track: string
    seed?: number
  }) {
    this.bars = validateSequence(sequence, bank, 'generator.' + track)
    this.track = track
    this.seed = seed
    this.sequence = {
      ...sequence,
      cycle: sequence.cycle?.slice(),
      variation: sequence.variation && { ...sequence.variation },
      patterns: [...sequence.patterns],
      weights: sequence.weights?.slice(),
    }
    this.hash = integer(seed, 'seed', 0, 0xffffffff)
    const key = sequence.shuffle ?? track
    for (let i = 0; i < key.length; i++) this.hash = Math.imul(this.hash ^ key.charCodeAt(i), 16777619)
    this.order = sequence.shuffle ? sequence.patterns.map((_, i) => i) : []
    this.total = sequence.weights?.reduce((a, b) => a + b, 0) ?? 0
  }

  private random(group: number) {
    let x = this.hash + Math.imul(group + 1, 0x9e3779b9)
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296
  }

  private shuffled(group: number) {
    const order = this.order,
      n = order.length
    // With two slots the only non-repeating sequence is strict alternation.
    const round = n <= 2 ? 0 : Math.floor(group / n)
    if (this.round !== round) {
      this.round = round
      for (let i = 0; i < n; i++) order[i] = i
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(this.random(round * n + i) * (i + 1))
        const temp = order[i]
        order[i] = order[j]
        order[j] = temp
      }
      // The first Fisher-Yates draw fixes the last slot. Read it directly for random seeks.
      if (round > 0 && order[0] === Math.floor(this.random(round * n - 1) * n)) {
        const temp = order[0]
        order[0] = order[1]
        order[1] = temp
      }
    }
    return order[group % n]
  }

  /** Return detached, phrase-relative MIDI events for the requested bar, including performance variations. */
  perform({ bar, bank, ppq }: { bar: number; bank: Record<string, Clip>; ppq: number }): Phrase {
    integer(ppq, 'ppq', 1, 32767)
    const id = this.pick({ bar })
    if (!Object.hasOwn(bank, id) || bank[id].bars !== this.bars) throw Error('Missing or incompatible clip ' + id)
    const slot = Math.floor((bar - 1) / this.bars)
    const performance = new Performance(
      bank,
      { ...this.sequence, patterns: [id], fill: undefined },
      this.track,
      this.seed,
      ppq,
    )
    const active = this.active({ bar })
    const events = performance.select(id, slot, active).events.map(({ event }) => ({ ...event }))
    const progression = bank[id].harmony?.chords
    const chord = progression?.[((bar - 1) % this.bars) % progression.length]
    return {
      id,
      startBar: slot * this.bars + 1,
      bars: this.bars,
      mode: active ? performance.mode(slot) : ('rest' as const),
      events,
      chord,
    }
  }

  /** Select the phrase covering the given one-based bar, including periodic fills. */
  pick({ bar }: { bar: number }) {
    const s = this.sequence
    const index = integer(bar, 'bar', 1) - 1
    if (s.fillEvery && index % s.fillEvery >= s.fillEvery - this.bars) return s.fill!
    const group = Math.floor(index / (s.changeEvery ?? this.bars))
    if (s.shuffle) {
      const section = this.cue(bar)?.section
      return s.patterns[section && section !== 'auto' ? section - 1 : this.shuffled(group)]
    }
    if (!s.weights) return s.patterns[group % s.patterns.length]
    let draw = this.random(group) * this.total
    for (let i = 0; i < s.weights.length; i++) {
      draw -= s.weights[i]
      if (draw < 0) return s.patterns[i]
    }
    return s.patterns[s.weights.length - 1]
  }
}
