import { monoGain, type PanLaw } from './pan.js'
import type { Event } from './midi.js'
import type { Strip } from './mixer.js'
import type { Region } from './sfz.js'
import type { AudioSample } from './wav.js'

/** An SFZ region prepared for one output rate. Envelope times are stored in output frames. */
export class Zone {
  /** Exclusive upper bound in source frames, converted from the inclusive SFZ end. */
  readonly end: number
  readonly loopStart: number
  /** Exclusive source frame where playback wraps during an active loop. */
  readonly loopEnd: number
  readonly left: number
  readonly right: number
  readonly delay: number
  readonly attack: number
  readonly hold: number
  readonly decay: number
  readonly sustain: number
  readonly release: number
  /** Linear amplitude multipliers indexed by MIDI velocity. */
  readonly velocity = new Float32Array(128)
  /** Source frames per output frame at the key center before key tracking and pitch bend. */
  readonly ratio: number

  /** Validates source bounds and precomputes pitch, velocity and pan for the voice loop. */
  constructor(
    readonly region: Region,
    readonly sample: AudioSample,
    rate: number,
    panLaw: PanLaw,
  ) {
    const v = region.values
    this.end = (v.end ?? sample.frameCount - 1) + 1
    this.loopStart = v.loop_start ?? 0
    this.loopEnd = (v.loop_end ?? this.end - 1) + 1
    if (
      this.end > sample.frameCount ||
      (v.offset ?? 0) >= this.end ||
      this.loopEnd > this.end ||
      this.loopStart >= this.loopEnd
    )
      throw RangeError(region.sample + ': invalid sample or loop bounds')
    const pan = (v.pan ?? 0) / 100,
      gain = 10 ** ((v.volume ?? 0) / 20)
    const mono = sample.channels.length === 1
    this.left = gain * (mono ? monoGain(-pan, panLaw) : 1 - Math.max(0, pan))
    this.right = gain * (mono ? monoGain(pan, panLaw) : 1 + Math.min(0, pan))
    this.delay = Math.round((v.ampeg_delay ?? 0) * rate)
    this.attack = Math.round((v.ampeg_attack ?? 0) * rate)
    this.hold = Math.round((v.ampeg_hold ?? 0) * rate)
    this.decay = Math.round((v.ampeg_decay ?? 0) * rate)
    this.sustain = (v.ampeg_sustain ?? 100) / 100
    this.release = Math.round((v.ampeg_release ?? 0) * rate)
    this.ratio = (sample.sampleRate / rate) * 2 ** (((v.transpose ?? 0) * 100 + (v.tune ?? 0)) / 1200)
    const curve = Object.keys(v).some((k) => k.startsWith('amp_velcurve_'))
    const tracking = (v.amp_veltrack ?? 100) / 100
    for (let i = 0; i < 128; i++) {
      const index = tracking < 0 ? 127 - i : i
      const level = curve ? region.velocityCurve[index] : (index / 127) ** 2
      this.velocity[i] = 1 - Math.abs(tracking) * (1 - level)
    }
  }

  /** Returns the linear pre-release amplitude at a voice age measured in output frames. */
  envelope(age: number) {
    let t = age - this.delay
    if (t < 0) return 0
    if (t < this.attack) return t / this.attack
    t -= this.attack + this.hold
    if (t < 0) return 1
    return t < this.decay ? 1 + ((this.sustain - 1) * t) / this.decay : this.sustain
  }
}

/** Per-instrument playback state. Shared samples never share controller or variation history. */
export class Part {
  readonly keys = Array.from({ length: 128 }, (): Zone[] => [])
  /** Round-robin counters indexed by channel times 128 plus key. */
  readonly sequence = new Uint32Array(128 * 16)
  readonly pedal = new Uint8Array(16)
  /** Pitch multipliers per channel. A value of one preserves tuning. */
  readonly bend = new Float64Array(16).fill(1)
  /** PRNG cursor saved with MIDI controller state at transport boundaries. */
  state: number
  readonly zones: Zone[] = []

  /** Derives a deterministic random stream from the project seed and track ID. */
  constructor(
    readonly strip: Strip,
    id: string,
    seed: number,
  ) {
    this.state = seed
    for (const c of id) this.state = Math.imul(this.state ^ c.charCodeAt(0), 16777619) >>> 0
  }

  /** Advances the instrument stream and returns a value in the half-open interval from zero to one. */
  random() {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0
    return this.state / 4294967296
  }
}

class Voice {
  active = false
  part!: Part
  zone!: Zone
  channel = 0
  trigger = 0
  age = 0
  pos = 0
  speed = 0
  amplitude = 0
  oneShot = false
  releasing = false
  sustained = false
  releaseAge = 0
  releaseLevel = 0

  start(part: Part, z: Zone, channel: number, key: number, velocity: number, trigger: number, oneShot = false) {
    const v = z.region.values
    this.part = part
    this.zone = z
    this.channel = channel
    this.oneShot = oneShot
    this.trigger = trigger
    this.pos = v.offset ?? 0
    this.speed = z.ratio * 2 ** (((key - z.region.pitch_keycenter) * (v.pitch_keytrack ?? 100)) / 1200)
    this.amplitude = z.velocity[velocity]
    this.age = 0
    this.releasing = false
    this.sustained = false
    this.active = true
  }

  release() {
    if (this.releasing || this.oneShot || this.zone.region.loop_mode === 'one_shot') return
    this.sustained = false
    this.releasing = true
    this.releaseAge = 0
    this.releaseLevel = this.zone.envelope(this.age)
    if (!this.zone.release || !this.releaseLevel) this.active = false
  }

  level() {
    return (
      this.amplitude *
      (this.releasing ? this.releaseLevel * (1 - this.releaseAge / this.zone.release) : this.zone.envelope(this.age))
    )
  }

  // Seek across an event-free span without synthesizing every intervening sample.
  advance(frames: number) {
    const z = this.zone
    const loop = z.region.loop_mode === 'loop_continuous' || (z.region.loop_mode === 'loop_sustain' && !this.releasing)
    this.pos += frames * this.speed * this.part.bend[this.channel]
    if (loop && this.pos >= z.loopEnd) this.pos = z.loopStart + ((this.pos - z.loopStart) % (z.loopEnd - z.loopStart))
    this.age += frames
    if (this.releasing) this.releaseAge += frames
    if ((!loop && this.pos >= z.end) || (this.releasing && this.releaseAge >= z.release)) this.active = false
  }

  process(from: number, to: number) {
    const z = this.zone,
      mode = this.oneShot ? 'one_shot' : z.region.loop_mode
    const looping = mode === 'loop_continuous' || (mode === 'loop_sustain' && !this.releasing)
    const end = looping ? z.loopEnd : z.end,
      span = end - z.loopStart
    const a = z.sample.channels[0],
      b = z.sample.channels[1] ?? a
    const step = this.speed * this.part.bend[this.channel]
    const { left, right } = this.part.strip
    for (let i = from; i < to; i++) {
      if (this.pos >= end) {
        if (!looping) {
          this.active = false
          break
        }
        this.pos = z.loopStart + ((this.pos - z.loopStart) % span)
      }
      const j = Math.floor(this.pos),
        fraction = this.pos - j
      // Interpolate across the loop boundary instead of reading into the release tail.
      const k = j + 1 < end ? j + 1 : looping ? z.loopStart : j
      const volume = this.level()
      left[i] += (a[j] + (a[k] - a[j]) * fraction) * volume * z.left
      right[i] += (b[j] + (b[k] - b[j]) * fraction) * volume * z.right
      this.pos += step
      this.age++
      if (this.releasing && ++this.releaseAge >= z.release) {
        this.active = false
        break
      }
      if (!looping && this.pos >= end) {
        this.active = false
        break
      }
    }
  }
}

/** A fixed voice pool shared across instrumental parts for one processor. */
export class Sampler {
  private voices: Voice[]
  /** Number of active voices replaced to enforce polyphony. */
  stolen = 0

  /** Allocates all voice slots before the first block. */
  constructor(polyphony: number) {
    this.voices = Array.from({ length: polyphony }, () => new Voice())
  }

  /** Advances active envelopes and sample cursors between MIDI events during a silent seek. */
  advance(frames: number) {
    for (const v of this.voices) if (v.active) v.advance(frames)
  }

  /** Store only mutable playback state. Zone and part indices avoid copying PCM at every seek. */
  capture(parts: Part[]) {
    return {
      parts: parts.map((p) => ({
        sequence: p.sequence.slice(),
        pedal: p.pedal.slice(),
        bend: p.bend.slice(),
        state: p.state,
      })),
      voices: this.voices.flatMap((v, index) => {
        if (!v.active) return []
        const { part, zone, ...fields } = v
        return [{ index, part: parts.indexOf(part), zone: part.zones.indexOf(zone), fields }]
      }),
    }
  }

  /** Restores a snapshot from the same prepared arrangement. */
  restore(parts: Part[], saved: ReturnType<Sampler['capture']>) {
    for (const v of this.voices) v.active = false
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i],
        snapshot = saved.parts[i]
      part.sequence.set(snapshot.sequence)
      part.bend.set(snapshot.bend)
      part.pedal.set(snapshot.pedal)
      part.state = snapshot.state
    }
    for (const item of saved.voices) {
      const voice = this.voices[item.index]
      Object.assign(voice, item.fields)
      voice.part = parts[item.part]
      voice.zone = voice.part.zones[item.zone]
    }
  }

  /** Whether another block is needed for an unaccompanied instrument. */
  get activeInput() {
    for (const v of this.voices) if (v.active && v.trigger < 0) return true
    return false
  }

  private allocate() {
    // Prefer releasing voices, then the lowest level and finally the oldest trigger.
    let best = this.voices[0]
    for (const v of this.voices) {
      if (!v.active) return v
      if (v.releasing !== best.releasing) {
        if (v.releasing) best = v
        continue
      }
      if (v.level() < best.level() || (v.level() === best.level() && v.trigger < best.trigger)) best = v
    }
    this.stolen++
    return best
  }

  /** Applies a scheduled event. A matching trigger ID links a release to its original note and layers. */
  dispatch(part: Part, event: Event, trigger: number, oneShot = false) {
    if (!('channel' in event)) return
    const ch = event.channel
    if (event.type === 'noteOn' && event.velocity) {
      const key = event.noteNumber,
        velocity = event.velocity
      // All layers of one trigger share the same sequence step and random draw.
      const seq = part.sequence[ch * 128 + key]++,
        random = part.random()
      for (const zone of part.keys[key]) {
        const r = zone.region,
          v = r.values
        if (
          velocity < r.lovel ||
          velocity > r.hivel ||
          (seq % v.seq_length) + 1 !== v.seq_position ||
          random < v.lorand ||
          random >= v.hirand
        )
          continue
        if (v.group)
          for (const voice of this.voices) {
            if (
              voice.active &&
              voice.part === part &&
              voice.trigger !== trigger &&
              voice.zone.region.values.off_by === v.group
            )
              voice.active = false
          }
        this.allocate().start(part, zone, ch, key, velocity, trigger, oneShot)
      }
      return
    }
    if (event.type === 'pitchBend') {
      part.bend[ch] = 2 ** (((event.value / 8192) * 2) / 12)
      return
    }
    const cc = event.type === 'controller' ? event.controllerType : -1
    if (event.type === 'controller' && cc === 64) part.pedal[ch] = Number(event.value >= 64)
    for (const v of this.voices) {
      if (!v.active || v.part !== part || v.channel !== ch) continue
      if (cc === 120) v.active = false
      else if (cc === 64 && !part.pedal[ch] && v.sustained) v.release()
      else if (cc === 123 || ((event.type === 'noteOff' || event.type === 'noteOn') && trigger === v.trigger)) {
        if (part.pedal[ch]) v.sustained = true
        else v.release()
      }
    }
  }

  /** Adds active voices to their strips over the half-open frame range within the current block. */
  process(from: number, to: number, inputOnly = false) {
    for (const v of this.voices) if (v.active && (!inputOnly || v.trigger < 0)) v.process(from, to)
  }
}
