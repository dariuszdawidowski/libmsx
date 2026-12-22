import { DelayLine } from './delay.js'

/** A stateful stereo insert. Use a separate instance for each signal path. */
export interface AudioEffect {
  /** Extra buffering in audio frames, excluding device and block delivery time. */
  readonly latencyFrames: number

  /** Replaces the first `frames` samples of both channels in place, carrying state between calls. */
  process(left: Float32Array, right: Float32Array, frames: number): void

  /** Clears detector and filter history before processing an unrelated signal. */
  reset(): void
}

/** An ordered insert entry. Levels use dB and frequencies use Hz. Times use milliseconds except for reverb decay in seconds. */
export type EffectSettings = { bypass?: boolean } & (
  | {
      type: 'compressor'
      /** ID of the post-fader track or bus that drives the linked detector. */
      sidechain?: string
      threshold?: number
      ratio?: number
      attack?: number
      release?: number
      makeup?: number
    }
  | { type: 'gain'; gain?: number }
  | { type: 'panner'; pan?: number }
  | { type: 'limiter'; ceiling?: number; release?: number }
  | { type: 'lowPass' | 'highPass'; frequency?: number; q?: number }
  | { type: 'bitcrusher'; bits?: number; hold?: number }
  | { type: 'delay'; time?: number; feedback?: number; mix?: number }
  | {
      type: 'reverb'
      /** Approximate time to decay by 60 dB in seconds, default 1.2. */
      decay?: number
      mix?: number
    }
  | { type: 'tapeWobble'; depth?: number; frequency?: number }
  | { type: 'vinylNoise'; level?: number; seed?: number; crackle?: number }
  | { type: 'saturation'; drive?: number }
  | { type: 'softClipper'; gain?: number; ceiling?: number; knee?: number }
  | { type: 'stereoWidth'; width?: number }
  | { type: 'equalizer'; frequency?: number; gain?: number; q?: number }
)

const ranges = {
  gain: { gain: [-120, 24] },
  panner: { pan: [-1, 1] },
  limiter: { ceiling: [-24, 0], release: [0, 5000] },
  lowPass: { frequency: [10, 96000], q: [0.1, 20] },
  highPass: { frequency: [10, 96000], q: [0.1, 20] },
  bitcrusher: { bits: [2, 24], hold: [1, 256] },
  delay: { time: [0.1, 4000], feedback: [0, 0.98], mix: [0, 1] },
  reverb: { decay: [0.1, 12], mix: [0, 1] },
  tapeWobble: { depth: [0, 10], frequency: [0.05, 10] },
  vinylNoise: { level: [-120, 0], seed: [0, 4294967295], crackle: [0, 100] },
  compressor: {
    threshold: [-96, 0],
    ratio: [1, 100],
    attack: [0, 1000],
    release: [0, 5000],
    makeup: [-24, 24],
  },
  saturation: { drive: [0, 1] },
  softClipper: { gain: [-24, 24], ceiling: [-24, 0], knee: [0, 24] },
  stereoWidth: { width: [0, 2] },
  equalizer: { frequency: [10, 96000], gain: [-24, 24], q: [0.1, 20] },
}

/** Checks the effect type, parameter names and ranges. Errors identify the project path. */
export function validateEffect(value: unknown, path: string): asserts value is EffectSettings {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('type' in value) ||
    typeof value.type !== 'string' ||
    !Object.hasOwn(ranges, value.type)
  )
    throw Error(path + '.type: unknown effect')
  const fields: Record<string, number[]> = ranges[value.type as keyof typeof ranges]
  for (const [key, v] of Object.entries(value)) {
    if (key === 'type') continue
    if (key === 'sidechain' && value.type === 'compressor') {
      if (typeof v !== 'string' || !v.trim()) throw Error(path + '.sidechain: expected strip ID')
      continue
    }
    if (key === 'bypass') {
      if (typeof v !== 'boolean') throw Error(path + '.bypass: expected boolean')
      continue
    }
    if (!Object.hasOwn(fields, key)) throw Error(path + '.' + key + ': unsupported parameter')
    if (['bits', 'hold', 'seed'].includes(key) && !Number.isInteger(v))
      throw Error(path + '.' + key + ': expected integer')
    const [min, max] = fields[key]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
      throw RangeError(path + '.' + key + ': expected ' + min + '..' + max)
  }
}

const amplitude = (db: number) => 10 ** (db / 20)

type Process = AudioEffect['process']
type Detector = { left: Float32Array; right: Float32Array }

/** Creates an independent zero-lookahead insert. EQ frequency must be below half the sample rate. */
export function createEffect({
  effect,
  sampleRate,
  detector,
}: {
  effect: EffectSettings
  sampleRate: number
  detector?: Detector
}): AudioEffect {
  validateEffect(effect, 'effect')
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 1) throw RangeError('Invalid sampleRate')
  const state = new Float64Array(4)
  if (effect.type === 'compressor' && effect.sidechain && !detector) throw Error('Missing sidechain detector')
  const lines: DelayLine[] = []
  const process = compile(effect, sampleRate, state, lines, detector)
  return {
    latencyFrames: 0,

    process(left, right, frames) {
      if (!Number.isInteger(frames) || frames < 0 || frames > left.length || frames > right.length)
        throw RangeError('Invalid effect frame count')
      if (detector && (frames > detector.left.length || frames > detector.right.length))
        throw RangeError('Short detector buffer')
      if (!effect.bypass) process(left, right, frames)
    },

    reset() {
      state.fill(0)
      for (const line of lines) line.reset()
    },
  }
}

function compile(
  effect: EffectSettings,
  rate: number,
  state: Float64Array,
  lines: DelayLine[],
  detector?: Detector,
): Process {
  function line(size: number) {
    const buffer = new DelayLine(size)
    lines.push(buffer)
    return buffer
  }

  switch (effect.type) {
    case 'gain':
    case 'panner': {
      const gain = effect.type === 'gain' ? amplitude(effect.gain ?? 0) : 1
      const pan = effect.type === 'panner' ? (effect.pan ?? 0) : 0
      const gl = gain * (1 - Math.max(0, pan)),
        gr = gain * (1 + Math.min(0, pan))
      return (l, r, n) => {
        for (let i = 0; i < n; i++) {
          l[i] *= gl
          r[i] *= gr
        }
      }
    }
    case 'limiter': {
      const ceiling = amplitude(effect.ceiling ?? -1)
      const release = effect.release ?? 80
      const decay = release ? Math.exp(-1000 / (rate * release)) : 0
      return (l, r, n) => {
        let reduction = state[0]
        for (let i = 0; i < n; i++) {
          const peak = Math.max(Math.abs(l[i]), Math.abs(r[i]))
          reduction = Math.max(reduction * decay, peak > ceiling ? 1 - ceiling / peak : 0)
          l[i] *= 1 - reduction
          r[i] *= 1 - reduction
        }
        state[0] = reduction
      }
    }
    case 'bitcrusher': {
      const scale = 2 ** ((effect.bits ?? 12) - 1)
      const hold = effect.hold ?? 1
      return (l, r, n) => {
        for (let i = 0; i < n; i++) {
          if (!state[0]) {
            state[1] = Math.round(l[i] * scale) / scale
            state[2] = Math.round(r[i] * scale) / scale
            state[0] = hold
          }
          l[i] = state[1]
          r[i] = state[2]
          state[0]--
        }
      }
    }
    case 'vinylNoise': {
      const gain = amplitude(effect.level ?? -48)
      const seed = effect.seed ?? 0
      const density = (effect.crackle ?? 4) / rate
      return (l, r, n) => {
        let x = state[1] ? state[0] : seed
        for (let i = 0; i < n; i++) {
          x = (Math.imul(x, 1664525) + 1013904223) >>> 0
          // Use the low bits for bipolar noise and the full draw to trigger sparse impulses.
          const noise = gain * ((x & 65535) / 32768 - 1) * (x < density * 4294967296 ? 8 : 1)
          l[i] += noise
          r[i] += noise
        }
        state[0] = x
        state[1] = 1
      }
    }
    case 'delay': {
      const frames = Math.max(1, Math.round(((effect.time ?? 250) * rate) / 1000))
      const feedback = effect.feedback ?? 0.3,
        wet = effect.mix ?? 0.25
      const a = line(frames),
        b = line(frames)
      return (l, r, n) => {
        for (let i = 0; i < n; i++) {
          const x = a.read(),
            y = b.read()
          a.write(l[i] + feedback * x)
          b.write(r[i] + feedback * y)
          l[i] = (1 - wet) * l[i] + wet * x
          r[i] = (1 - wet) * r[i] + wet * y
        }
      }
    }
    case 'tapeWobble': {
      const depth = ((effect.depth ?? 1.5) * rate) / 1000
      const delta = (2 * Math.PI * (effect.frequency ?? 0.6)) / rate
      const a = line(Math.ceil(2 * depth) + 2),
        b = line(Math.ceil(2 * depth) + 2)
      return (l, r, n) => {
        if (!depth) return
        let phase = state[0]
        for (let i = 0; i < n; i++) {
          const distance = 1 + depth * (1 + Math.sin(phase))
          const k = Math.floor(distance),
            t = distance - k
          const x = a.read(k) * (1 - t) + a.read(k + 1) * t
          const y = b.read(k) * (1 - t) + b.read(k + 1) * t
          a.write(l[i])
          b.write(r[i])
          l[i] = x
          r[i] = y
          phase += delta
          if (phase >= 2 * Math.PI) phase %= 2 * Math.PI
        }
        state[0] = phase
      }
    }
    case 'reverb': {
      const wet = effect.mix ?? 0.2
      const decay = effect.decay ?? 1.2
      // Parallel combs use different delay lengths per channel. A loop loses 60 dB in decay seconds.
      const bank = (ms: number) => {
        const size = Math.max(1, Math.round((ms * rate) / 1000))
        const buffer = line(size)
        const feedback = 0.001 ** (size / (rate * decay))
        return (input: number) => {
          const out = buffer.read()
          buffer.write(input + feedback * out)
          return out
        }
      }
      const a = bank(29.7),
        b = bank(37.1),
        c = bank(41.1),
        d = bank(43.7)
      const e = bank(30.9),
        f = bank(38.3),
        g = bank(42.3),
        h = bank(44.9)
      return (l, r, n) => {
        for (let i = 0; i < n; i++) {
          const x = l[i],
            y = r[i]
          l[i] = (1 - wet) * x + wet * 0.25 * (a(x) + b(x) + c(x) + d(x))
          r[i] = (1 - wet) * y + wet * 0.25 * (e(y) + f(y) + g(y) + h(y))
        }
      }
    }
    case 'compressor': {
      const { threshold = -18, ratio = 3, attack = 10, release = 120, makeup = 0 } = effect
      const limit = amplitude(threshold),
        gain = amplitude(makeup),
        exponent = 1 / ratio - 1

      const coefficient = (ms: number) => (ms === 0 ? 1 : -Math.expm1(-1000 / (rate * ms)))

      const rise = coefficient(attack),
        fall = coefficient(release)

      return (l, r, n) => {
        const left = detector?.left ?? l,
          right = detector?.right ?? r
        let peak = state[0]
        for (let i = 0; i < n; i++) {
          // One detector drives both channels to keep the stereo image stable.
          const input = Math.max(Math.abs(left[i]), Math.abs(right[i]))
          peak += (input - peak) * (input > peak ? rise : fall)
          const g = peak > limit ? gain * (peak / limit) ** exponent : gain
          l[i] *= g
          r[i] *= g
        }
        state[0] = peak
      }
    }
    case 'saturation': {
      const d = 3 * (effect.drive ?? 0.25)

      const shape = (x: number) => (x * (1 + d)) / (1 + d * Math.abs(x))

      return (l, r, n) => {
        if (d === 0) return
        for (let i = 0; i < n; i++) {
          l[i] = shape(l[i])
          r[i] = shape(r[i])
        }
      }
    }
    case 'softClipper': {
      const gain = amplitude(effect.gain ?? 0),
        ceiling = amplitude(effect.ceiling ?? -1)
      const start = ceiling * amplitude(-(effect.knee ?? 3)),
        span = ceiling - start

      // Unity slope at the knee, approaching the ceiling without a delay line.
      const clip = (x: number) => {
        const excess = Math.abs(x) - start
        if (excess <= 0) return x
        return Math.sign(x) * (start + (span * excess) / (span + excess))
      }

      return (l, r, n) => {
        for (let i = 0; i < n; i++) {
          l[i] = clip(l[i] * gain)
          r[i] = clip(r[i] * gain)
        }
      }
    }
    case 'stereoWidth': {
      const delta = ((effect.width ?? 1) - 1) / 2

      return (l, r, n) => {
        if (delta === 0) return
        for (let i = 0; i < n; i++) {
          const side = (l[i] - r[i]) * delta
          l[i] += side
          r[i] -= side
        }
      }
    }
    case 'lowPass':
    case 'highPass':
    case 'equalizer': {
      const eq = effect.type === 'equalizer'
      const gain = eq ? (effect.gain ?? 0) : 0
      const { frequency = 1000, q = eq ? 1 : Math.SQRT1_2 } = effect
      if (frequency >= rate / 2) throw RangeError(effect.type + '.frequency must be below half the sample rate')
      // Biquad in transposed direct form II. Each channel has two independent delays.
      const w = (2 * Math.PI * frequency) / rate,
        A = 10 ** (gain / 40),
        alpha = Math.sin(w) / (2 * q)
      const a0 = 1 + alpha / A,
        sign = effect.type === 'lowPass' ? 1 : -1,
        a1 = (-2 * Math.cos(w)) / a0,
        b0 = eq ? (1 + alpha * A) / a0 : (1 - sign * Math.cos(w)) / (2 * a0),
        b1 = eq ? a1 : 2 * sign * b0,
        b2 = eq ? (1 - alpha * A) / a0 : b0,
        a2 = (1 - alpha / A) / a0

      const filter = (c: Float32Array, n: number, k: number) => {
        let x1 = state[k],
          x2 = state[k + 1]
        for (let i = 0; i < n; i++) {
          const x = c[i],
            y = b0 * x + x1
          x1 = (eq ? b1 * (x - y) : b1 * x - a1 * y) + x2
          x2 = b2 * x - a2 * y
          c[i] = y
        }
        state[k] = x1
        state[k + 1] = x2
      }

      return (l, r, n) => {
        if (eq && gain === 0) return
        filter(l, n, 0)
        filter(r, n, 2)
      }
    }
  }
}
