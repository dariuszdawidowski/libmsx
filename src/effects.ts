export interface AudioEffect {
    readonly latencyFrames: number
    process(left: Float32Array, right: Float32Array, frames: number): void
    reset(): void
}

export type EffectSettings = { bypass?: boolean } & (
    | {
          type: 'compressor'
          threshold?: number
          ratio?: number
          attack?: number
          release?: number
          makeup?: number
      }
    | { type: 'saturation'; drive?: number }
    | { type: 'softClipper'; gain?: number; ceiling?: number; knee?: number }
    | { type: 'stereoWidth'; width?: number }
    | { type: 'equalizer'; frequency?: number; gain?: number; q?: number }
)

const ranges = {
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

export function validateEffect(
    value: unknown,
    path: string,
): asserts value is EffectSettings {
    if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !('type' in value) ||
        typeof value.type !== 'string' ||
        !Object.hasOwn(ranges, value.type)
    )
        throw Error(path + '.type: unknown effect')
    const fields: Record<string, number[]> =
        ranges[value.type as keyof typeof ranges]
    for (const [key, v] of Object.entries(value)) {
        if (key === 'type') continue
        if (key === 'bypass') {
            if (typeof v !== 'boolean')
                throw Error(path + '.bypass: expected boolean')
            continue
        }
        if (!Object.hasOwn(fields, key))
            throw Error(path + '.' + key + ': unsupported parameter')
        const [min, max] = fields[key]
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
            throw RangeError(
                path + '.' + key + ': expected ' + min + '..' + max,
            )
    }
}

const amplitude = (db: number) => 10 ** (db / 20)
type Process = AudioEffect['process']

// Each instance owns its filter delays or detector history. No lookahead.
export function createEffect({
    effect,
    sampleRate,
}: {
    effect: EffectSettings
    sampleRate: number
}): AudioEffect {
    validateEffect(effect, 'effect')
    if (!Number.isSafeInteger(sampleRate) || sampleRate < 1)
        throw RangeError('Invalid sampleRate')
    const state = new Float64Array(4)
    const process = compile(effect, sampleRate, state)
    return {
        latencyFrames: 0,
        process(left, right, frames) {
            if (
                !Number.isInteger(frames) ||
                frames < 0 ||
                frames > left.length ||
                frames > right.length
            )
                throw RangeError('Invalid effect frame count')
            if (!effect.bypass) process(left, right, frames)
        },
        reset() {
            state.fill(0)
        },
    }
}

function compile(
    effect: EffectSettings,
    rate: number,
    state: Float64Array,
): Process {
    switch (effect.type) {
        case 'compressor': {
            const {
                threshold = -18,
                ratio = 3,
                attack = 10,
                release = 120,
                makeup = 0,
            } = effect
            const limit = amplitude(threshold),
                gain = amplitude(makeup),
                exponent = 1 / ratio - 1
            const coefficient = (ms: number) =>
                ms === 0 ? 1 : -Math.expm1(-1000 / (rate * ms))
            const rise = coefficient(attack),
                fall = coefficient(release)
            return (l, r, n) => {
                let peak = state[0]
                for (let i = 0; i < n; i++) {
                    const input = Math.max(Math.abs(l[i]), Math.abs(r[i]))
                    peak += (input - peak) * (input > peak ? rise : fall)
                    const g =
                        peak > limit ? gain * (peak / limit) ** exponent : gain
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
                return (
                    Math.sign(x) * (start + (span * excess) / (span + excess))
                )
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
        case 'equalizer': {
            const { frequency = 1000, gain = 0, q = 1 } = effect
            if (frequency >= rate / 2)
                throw RangeError(
                    'equalizer.frequency must be below half the sample rate',
                )
            // Peaking biquad in transposed direct form II. Each channel has two independent delays.
            const w = (2 * Math.PI * frequency) / rate,
                A = 10 ** (gain / 40),
                alpha = Math.sin(w) / (2 * q)
            const a0 = 1 + alpha / A,
                b0 = (1 + alpha * A) / a0,
                b1 = (-2 * Math.cos(w)) / a0,
                b2 = (1 - alpha * A) / a0,
                a2 = (1 - alpha / A) / a0
            const filter = (c: Float32Array, n: number, k: number) => {
                let x1 = state[k],
                    x2 = state[k + 1]
                for (let i = 0; i < n; i++) {
                    const x = c[i],
                        y = b0 * x + x1
                    x1 = b1 * (x - y) + x2
                    x2 = b2 * x - a2 * y
                    c[i] = y
                }
                state[k] = x1
                state[k + 1] = x2
            }
            return (l, r, n) => {
                if (gain === 0) return
                filter(l, n, 0)
                filter(r, n, 2)
            }
        }
    }
}
