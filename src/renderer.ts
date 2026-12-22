import { checkPanLaw, monoGain, type PanLaw } from './pan.js'
import type { Event, MidiFile } from './midi.js'
import { integer, type TimePosition, type TempoMap } from './time.js'
import { ProjectDocument } from './project.js'
import { Mixer, type Strip } from './mixer.js'
import { Sampler, Part, Zone } from './sampler.js'
import type { InstrumentDefinition } from './sfz.js'
import { AudioSample } from './wav.js'

export interface AudioOptions {
    sampleRate?: number
    blockSize?: number
    polyphony?: number
    seed?: number
    panLaw?: PanLaw
}
export interface ProcessorOptions extends AudioOptions {
    effects?: boolean
    tracks?: string[]
}
export interface RenderOptions extends ProcessorOptions {
    start?: TimePosition
    end?: TimePosition
    tailSeconds?: number
}
export function audioSettings(options: AudioOptions) {
    return {
        sampleRate: integer(
            options.sampleRate ?? 44100,
            'sampleRate',
            1,
            384000,
        ),
        blockSize: integer(options.blockSize ?? 256, 'blockSize', 1, 65536),
        polyphony: integer(options.polyphony ?? 128, 'polyphony', 1, 4096),
        panLaw: checkPanLaw(options.panLaw ?? -3, 'panLaw'),
        seed: integer(options.seed ?? 0, 'seed', 0, 0xffffffff),
    }
}
interface Source {
    document: ProjectDocument
    midi?: MidiFile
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

export class AudioProcessor {
    readonly sampleRate: number
    readonly blockSize: number
    readonly durationFrames: number
    private map?: TempoMap
    private queue: Scheduled[] = []
    private clips: Clip[] = []
    private cursor = 0
    private frame = 0
    private mixer: Mixer
    private sampler: Sampler
    get latencyFrames() {
        return this.mixer.latencyFrames
    }
    get position() {
        return this.frame
    }
    get stolenVoices() {
        return this.sampler.stolen
    }
    meter(id = 'master') {
        const strip = this.mixer.strips.get(id)
        if (!strip) throw Error('Unknown mixer strip ' + id)
        return strip.meter
    }
    constructor(source: Source, options: ProcessorOptions) {
        const { document, midi } = source
        const data = document.data
        // Revalidate mutable routing before compiling the graph.
        new ProjectDocument(data, document.file)
        const { sampleRate, blockSize, polyphony, seed, panLaw } =
            audioSettings(options)
        this.sampleRate = sampleRate
        this.blockSize = blockSize
        this.map = midi?.map
        for (const id of options.tracks ?? [])
            if (!Object.hasOwn(data.track, id))
                throw Error('Unknown track ' + id)
        this.mixer = new Mixer(
            data,
            blockSize,
            sampleRate,
            options.effects ?? true,
            options.tracks,
        )
        this.sampler = new Sampler(polyphony)
        let duration = 0
        for (const t of midi?.tracks ?? [])
            for (const event of t.events)
                duration = Math.max(duration, this.at({ ticks: event.tick }))
        for (const [id, t] of Object.entries(data.track)) {
            const strip = this.mixer.strips.get(id)!
            if (t.audio !== undefined) {
                const sample = source.sample(id),
                    start = t.start ? this.at(t.start) : 0,
                    end =
                        start +
                        Math.ceil(
                            (sample.frameCount * sampleRate) /
                                sample.sampleRate,
                        )
                if (!strip.settings.mute)
                    this.clips.push({
                        sample,
                        strip,
                        start,
                        end,
                        gain:
                            sample.channels.length === 1
                                ? monoGain(0, panLaw)
                                : 1,
                    })
                duration = Math.max(duration, end)
                continue
            }
            if (strip.settings.mute) continue
            const track = midi?.tracks[t.midi],
                definition = source.instruments.get(id)
            if (!track || !definition)
                throw Error('Missing MIDI or instrument for ' + id)
            const part = new Part(strip, id, seed)
            for (const region of definition.regions) {
                const zone = new Zone(
                    region,
                    source.sample(id, region.sample),
                    sampleRate,
                    panLaw,
                )
                for (let key = region.lokey; key <= region.hikey; key++)
                    part.keys[key].push(zone)
            }
            for (const event of track.events) {
                if (
                    !('channel' in event) ||
                    (t.channel !== undefined && event.channel !== t.channel)
                )
                    continue
                if (
                    !['noteOn', 'noteOff', 'controller', 'pitchBend'].includes(
                        event.type,
                    )
                )
                    continue
                this.queue.push({
                    event: { ...event },
                    frame: this.at({ ticks: event.tick }),
                    part,
                    track: t.midi,
                    trigger: -1,
                })
            }
        }
        this.durationFrames = integer(duration, 'duration')
        this.queue.sort(
            (a, b) =>
                a.frame - b.frame ||
                a.event.tick - b.event.tick ||
                a.track - b.track,
        )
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
    at(time: TimePosition) {
        // Physical audio positions must never pass through a MIDI tick grid.
        if ('ticks' in time || 'bar' in time) {
            if (!this.map) throw Error('Musical positions require MIDI')
            return this.map.time(time, { sampleRate: this.sampleRate }).frames
        }
        const seconds =
            'frames' in time
                ? integer(time.frames, 'frames') /
                  integer(time.sampleRate, 'sampleRate', 1)
                : 'milliseconds' in time
                  ? time.milliseconds / 1000
                  : time.seconds
        if (seconds < 0 || !Number.isFinite(seconds))
            throw RangeError('Invalid time')
        return integer(Math.round(seconds * this.sampleRate), 'frame')
    }
    process(left: Float32Array, right: Float32Array, frames: number) {
        integer(frames, 'frames', 1, this.blockSize)
        if (
            (left.buffer === right.buffer &&
                Math.abs(left.byteOffset - right.byteOffset) <
                    frames * Float32Array.BYTES_PER_ELEMENT) ||
            left.length < frames ||
            right.length < frames
        )
            throw RangeError(
                'Expected two separate PCM buffers of sufficient length',
            )
        this.mixer.clear(frames)
        let offset = 0
        const end = this.frame + frames
        while (
            this.cursor < this.queue.length &&
            this.queue[this.cursor].frame < end
        ) {
            const item = this.queue[this.cursor++],
                next = item.frame - this.frame
            if (next > offset) this.sampler.process(offset, next)
            this.sampler.dispatch(item.part, item.event, item.trigger)
            offset = next
        }
        if (offset < frames) this.sampler.process(offset, frames)
        for (const clip of this.clips) {
            const { start, sample, strip, gain } = clip
            const a = sample.channels[0],
                b = sample.channels[1] ?? a
            const stop = Math.min(end, clip.end)
            for (
                let frame = Math.max(start, this.frame);
                frame < stop;
                frame++
            ) {
                const pos =
                        ((frame - start) * sample.sampleRate) / this.sampleRate,
                    j = Math.floor(pos),
                    k = Math.min(j + 1, a.length - 1)
                const i = frame - this.frame
                strip.left[i] += gain * (a[j] + (a[k] - a[j]) * (pos - j))
                strip.right[i] += gain * (b[j] + (b[k] - b[j]) * (pos - j))
            }
        }
        this.mixer.finish(left, right, frames)
        this.frame = end
    }
}

export function renderPCM(processor: AudioProcessor, options: RenderOptions) {
    const { sampleRate, blockSize } = processor
    const start = options.start ? processor.at(options.start) : 0
    const stop = options.end
        ? processor.at(options.end)
        : processor.durationFrames
    if (stop < start) throw RangeError('End precedes start')
    const end = integer(
        stop + processor.at({ seconds: options.tailSeconds ?? 0 }),
        'end',
    )
    const count = integer(end - start, 'render length', 1)
    const channels = [new Float32Array(count), new Float32Array(count)]
    const l = new Float32Array(blockSize),
        r = new Float32Array(blockSize)
    // Run the prefix to reconstruct envelopes, sustain and deterministic variation.
    while (processor.position < end) {
        const pos = processor.position,
            n = Math.min(blockSize, end - pos)
        processor.process(l, r, n)
        if (pos + n <= start) continue
        const skip = Math.max(start - pos, 0),
            out = pos + skip - start
        channels[0].set(l.subarray(skip, n), out)
        channels[1].set(r.subarray(skip, n), out)
    }
    return new AudioSample(channels, sampleRate)
}
