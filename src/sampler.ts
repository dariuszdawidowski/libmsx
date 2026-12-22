import { monoGain, type PanLaw } from './pan.js'
import type { Event } from './midi.js'
import type { Strip } from './mixer.js'
import type { Region } from './sfz.js'
import type { AudioSample } from './wav.js'

export class Zone {
    readonly end: number
    readonly loopStart: number
    readonly loopEnd: number
    readonly left: number
    readonly right: number
    readonly delay: number
    readonly attack: number
    readonly hold: number
    readonly decay: number
    readonly sustain: number
    readonly release: number
    readonly velocity = new Float32Array(128)
    readonly ratio: number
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
        this.left =
            gain * (mono ? monoGain(-pan, panLaw) : 1 - Math.max(0, pan))
        this.right =
            gain * (mono ? monoGain(pan, panLaw) : 1 + Math.min(0, pan))
        this.delay = Math.round((v.ampeg_delay ?? 0) * rate)
        this.attack = Math.round((v.ampeg_attack ?? 0) * rate)
        this.hold = Math.round((v.ampeg_hold ?? 0) * rate)
        this.decay = Math.round((v.ampeg_decay ?? 0) * rate)
        this.sustain = (v.ampeg_sustain ?? 100) / 100
        this.release = Math.round((v.ampeg_release ?? 0) * rate)
        this.ratio =
            (sample.sampleRate / rate) *
            2 ** (((v.transpose ?? 0) * 100 + (v.tune ?? 0)) / 1200)
        const curve = Object.keys(v).some((k) => k.startsWith('amp_velcurve_'))
        const tracking = (v.amp_veltrack ?? 100) / 100
        for (let i = 0; i < 128; i++) {
            const index = tracking < 0 ? 127 - i : i
            const level = curve
                ? region.velocityCurve[index]
                : (index / 127) ** 2
            this.velocity[i] = 1 - Math.abs(tracking) * (1 - level)
        }
    }
    envelope(age: number) {
        let t = age - this.delay
        if (t < 0) return 0
        if (t < this.attack) return t / this.attack
        t -= this.attack + this.hold
        if (t < 0) return 1
        return t < this.decay
            ? 1 + ((this.sustain - 1) * t) / this.decay
            : this.sustain
    }
}

export class Part {
    readonly keys = Array.from({ length: 128 }, (): Zone[] => [])
    readonly sequence = new Uint32Array(128 * 16)
    readonly pedal = new Uint8Array(16)
    readonly bend = new Float64Array(16).fill(1)
    private state: number
    constructor(
        readonly strip: Strip,
        id: string,
        seed: number,
    ) {
        this.state = seed
        for (const c of id)
            this.state = Math.imul(this.state ^ c.charCodeAt(0), 16777619) >>> 0
    }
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
    releasing = false
    sustained = false
    releaseAge = 0
    releaseLevel = 0
    start(
        part: Part,
        z: Zone,
        channel: number,
        key: number,
        velocity: number,
        trigger: number,
    ) {
        const v = z.region.values
        this.part = part
        this.zone = z
        this.channel = channel
        this.trigger = trigger
        this.pos = v.offset ?? 0
        this.speed =
            z.ratio *
            2 **
                (((key - z.region.pitch_keycenter) *
                    (v.pitch_keytrack ?? 100)) /
                    1200)
        this.amplitude = z.velocity[velocity]
        this.age = 0
        this.releasing = false
        this.sustained = false
        this.active = true
    }
    release() {
        if (this.releasing || this.zone.region.loop_mode === 'one_shot') return
        this.sustained = false
        this.releasing = true
        this.releaseAge = 0
        this.releaseLevel = this.zone.envelope(this.age)
        if (!this.zone.release || !this.releaseLevel) this.active = false
    }
    level() {
        return (
            this.amplitude *
            (this.releasing
                ? this.releaseLevel * (1 - this.releaseAge / this.zone.release)
                : this.zone.envelope(this.age))
        )
    }
    process(from: number, to: number) {
        const z = this.zone,
            mode = z.region.loop_mode
        const looping =
            mode === 'loop_continuous' ||
            (mode === 'loop_sustain' && !this.releasing)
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

export class Sampler {
    private voices: Voice[]
    stolen = 0
    constructor(polyphony: number) {
        this.voices = Array.from({ length: polyphony }, () => new Voice())
    }
    private allocate() {
        let best = this.voices[0]
        for (const v of this.voices) {
            if (!v.active) return v
            if (v.releasing !== best.releasing) {
                if (v.releasing) best = v
                continue
            }
            if (
                v.level() < best.level() ||
                (v.level() === best.level() && v.trigger < best.trigger)
            )
                best = v
        }
        this.stolen++
        return best
    }
    dispatch(part: Part, event: Event, trigger: number) {
        if (!('channel' in event)) return
        const ch = event.channel
        if (event.type === 'noteOn' && event.velocity) {
            const key = event.noteNumber,
                velocity = event.velocity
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
                this.allocate().start(part, zone, ch, key, velocity, trigger)
            }
            return
        }
        if (event.type === 'pitchBend') {
            part.bend[ch] = 2 ** (((event.value / 8192) * 2) / 12)
            return
        }
        const cc = event.type === 'controller' ? event.controllerType : -1
        if (event.type === 'controller' && cc === 64)
            part.pedal[ch] = Number(event.value >= 64)
        for (const v of this.voices) {
            if (!v.active || v.part !== part || v.channel !== ch) continue
            if (cc === 120) v.active = false
            else if (cc === 64 && !part.pedal[ch] && v.sustained) v.release()
            else if (
                cc === 123 ||
                ((event.type === 'noteOff' || event.type === 'noteOn') &&
                    trigger === v.trigger)
            ) {
                if (part.pedal[ch]) v.sustained = true
                else v.release()
            }
        }
    }
    process(from: number, to: number) {
        for (const v of this.voices) if (v.active) v.process(from, to)
    }
}
