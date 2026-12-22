import * as wave from 'wavefile'
import { read, write, type FileOptions } from './resources.js'
import { integer } from './time.js'
// Node loads the CommonJS build, while browser bundlers select the named ESM export.
const { WaveFile } = (Reflect.get(wave, 'default') ?? wave) as typeof wave
export type BitDepth = 8 | 16 | 24 | 32 | '32f'
export interface Encoding {
    bitDepth?: BitDepth
}
export class AudioSample {
    readonly frameCount: number
    constructor(
        readonly channels: Float32Array[],
        readonly sampleRate: number,
        readonly bitDepth: BitDepth = '32f',
    ) {
        integer(sampleRate, 'sampleRate', 1)
        integer(channels.length, 'channels', 1, 2)
        this.frameCount = integer(channels[0].length, 'frames', 1)
        for (const c of channels)
            if (c.length !== this.frameCount || !c.every(Number.isFinite))
                throw Error('Invalid PCM data')
    }
    static load(options: FileOptions) {
        return read(options, WavCodec.decode)
    }
    save(options: FileOptions & Encoding) {
        return write(
            options,
            WavCodec.encode({ sample: this, bitDepth: options.bitDepth }),
        )
    }
    private edit(transform: (c: Float32Array) => Float32Array) {
        return new AudioSample(this.channels.map(transform), this.sampleRate)
    }
    trim({
        start,
        end,
    }: {
        start: { frames: number }
        end: { frames: number }
    }) {
        integer(start.frames, 'start', 0, this.frameCount - 1)
        integer(end.frames, 'end', start.frames + 1, this.frameCount)
        return this.edit((c) => c.slice(start.frames, end.frames))
    }
    reverse() {
        return this.edit((c) => c.slice().reverse())
    }
    normalize({ peak = 0 } = {}) {
        if (!Number.isFinite(peak) || peak > 0)
            throw RangeError('Invalid peak dBFS')
        let max = 0
        for (const c of this.channels)
            for (const x of c) max = Math.max(max, Math.abs(x))
        const gain = max ? 10 ** (peak / 20) / max : 1
        return this.edit((c) => c.map((x) => x * gain))
    }
    private fade(
        duration: { frames: number } | { milliseconds: number },
        out: boolean,
    ) {
        const n = integer(
            'frames' in duration
                ? duration.frames
                : Math.round((duration.milliseconds * this.sampleRate) / 1000),
            'fade length',
            1,
            this.frameCount,
        )
        return this.edit((c) =>
            c.map(
                (x, i) =>
                    x *
                    Math.min(
                        1,
                        (out ? c.length - i - 1 : i) / Math.max(1, n - 1),
                    ),
            ),
        )
    }
    fadeIn(duration: { frames: number } | { milliseconds: number }) {
        return this.fade(duration, false)
    }
    fadeOut(duration: { frames: number } | { milliseconds: number }) {
        return this.fade(duration, true)
    }
    resample({ sampleRate }: { sampleRate: number }) {
        integer(sampleRate, 'sampleRate', 1)
        const ratio = this.sampleRate / sampleRate
        return new AudioSample(
            this.channels.map((c) =>
                Float32Array.from(
                    { length: Math.max(1, Math.round(c.length / ratio)) },
                    (_, i) => {
                        const pos = i * ratio,
                            j = Math.floor(pos)
                        return (
                            c[j] +
                            (c[Math.min(j + 1, c.length - 1)] - c[j]) *
                                (pos - j)
                        )
                    },
                ),
            ),
            sampleRate,
        )
    }
}
export class WavCodec {
    static decode(bytes: Uint8Array) {
        const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        if (
            bytes.length < 44 ||
            v.getUint32(0) !== 0x52494646 ||
            v.getUint32(8) !== 0x57415645
        )
            throw Error('Invalid RIFF/WAVE header')
        const end = v.getUint32(4, true) + 8
        if (end > bytes.length) throw Error('Truncated WAV')
        let data = 0,
            fmt = 0
        for (let i = 12; i + 8 <= end;) {
            const size = v.getUint32(i + 4, true)
            if (i + 8 + size > end) throw Error('Truncated WAV chunk')
            if (v.getUint32(i) === 0x666d7420 && size >= 16) fmt = i + 8
            if (v.getUint32(i) === 0x64617461) data = size
            i += 8 + size + (size % 2)
        }
        if (!fmt || !data) throw Error('Missing WAV format or data')
        const format = v.getUint16(fmt, true),
            count = integer(v.getUint16(fmt + 2, true), 'channels', 1, 2),
            rate = v.getUint32(fmt + 4, true),
            bits = v.getUint16(fmt + 14, true)
        if (!(
            (format === 1 && [8, 16, 24, 32].includes(bits)) ||
            (format === 3 && bits === 32)
        ))
            throw Error('Unsupported WAV format')
        const frames = integer((data * 8) / (bits * count), 'frames', 1)
        const raw = new WaveFile(bytes).getSamples(true)
        // wavefile includes the RIFF padding byte for odd-length unsigned PCM8.
        const paddedByte =
            bits === 8 && data % 2 === 1 && raw.length === data + 1
        if (!paddedByte && raw.length !== frames * count)
            throw Error('WAV sample count mismatch')
        const scale = format === 3 ? 1 : 2 ** (bits - 1)
        const channels = Array.from({ length: count }, (_, ch) =>
            Float32Array.from(
                { length: frames },
                (_, i) =>
                    (raw[i * count + ch] - (bits === 8 ? 128 : 0)) / scale,
            ),
        )
        return new AudioSample(
            channels,
            rate,
            format === 3 ? '32f' : (bits as BitDepth),
        )
    }
    static encode({
        sample,
        bitDepth = 24,
    }: { sample: AudioSample } & Encoding) {
        if (![8, 16, 24, 32, '32f'].includes(bitDepth))
            throw Error('Unsupported WAV bit depth')
        const scale = bitDepth === '32f' ? 1 : 2 ** (bitDepth - 1)
        const raw = new Float64Array(sample.frameCount * sample.channels.length)
        sample.channels.forEach((c, ch) =>
            c.forEach((x, i) => {
                if (!Number.isFinite(x)) throw Error('Non-finite PCM value')
                raw[i * sample.channels.length + ch] =
                    bitDepth === '32f'
                        ? x
                        : Math.min(
                              scale - 1,
                              Math.max(-scale, Math.round(x * scale)),
                          ) + (bitDepth === 8 ? 128 : 0)
            }),
        )
        const wav = new WaveFile()
        wav.fromScratch(
            sample.channels.length,
            sample.sampleRate,
            String(bitDepth),
            raw,
        )
        const bytes = wav.toBuffer()
        if (bytes.length % 2 === 0) return bytes
        const padded = new Uint8Array(bytes.length + 1)
        padded.set(bytes)
        new DataView(padded.buffer).setUint32(4, padded.length - 8, true)
        return padded
    }
}
