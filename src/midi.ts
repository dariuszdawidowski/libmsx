import { parseMidi, writeMidi, type MidiEvent } from 'midi-file'
import { read, write, type FileOptions } from './resources.js'
import { TempoMap, integer, type TimePosition } from './time.js'
export { TempoMap, type TimePosition }
type Absolute<T> = T extends MidiEvent
    ? Omit<T, 'deltaTime'> & { tick: number }
    : never
export type Event = Absolute<MidiEvent>
export interface Note {
    note: number
    velocity: number
    channel: number
    startTick: number
    durationTicks: number
    releaseVelocity: number
}
export class MidiTrack {
    constructor(public events: Event[] = []) {}
    get name() {
        return this.events.find((e) => e.type === 'trackName')?.text
    }
    get notes() {
        const pending = new Map<number, Note[]>(),
            notes: Note[] = []
        const matched = new Set<Note>()
        for (const event of this.events) {
            if (event.type !== 'noteOn' && event.type !== 'noteOff') continue
            const { channel, noteNumber: note, velocity, tick } = event,
                key = channel * 128 + note
            const queue = pending.get(key) ?? []
            if (event.type === 'noteOn' && velocity) {
                queue.push({
                    note,
                    channel,
                    velocity,
                    startTick: tick,
                    durationTicks: 0,
                    releaseVelocity: 0,
                })
                notes.push(queue.at(-1)!)
                pending.set(key, queue)
            } else {
                const start = queue.shift()
                if (start) {
                    start.durationTicks = tick - start.startTick
                    start.releaseVelocity = velocity
                    matched.add(start)
                }
            }
        }
        return notes.filter((n) => matched.has(n))
    }
    add({
        note,
        velocity,
        channel = 0,
        start,
        duration,
    }: {
        note: number
        velocity: number
        channel?: number
        start: { ticks: number }
        duration: { ticks: number }
    }) {
        integer(note, 'note', 0, 127)
        integer(velocity, 'velocity', 1, 127)
        integer(channel, 'channel', 0, 15)
        const tick = integer(start.ticks, 'start'),
            end = integer(tick + integer(duration.ticks, 'duration', 1), 'end')
        for (const e of this.events)
            if (e.type === 'endOfTrack') e.tick = Math.max(end, e.tick)
        this.events.push(
            { type: 'noteOn', tick, noteNumber: note, velocity, channel },
            {
                type: 'noteOff',
                tick: end,
                noteNumber: note,
                velocity: 0,
                channel,
            },
        )
        this.events.sort(
            (a, b) =>
                a.tick - b.tick ||
                Number(a.type === 'endOfTrack') -
                    Number(b.type === 'endOfTrack'),
        )
    }
}
export class MidiFile {
    readonly format: 0 | 1
    readonly ppq: number
    readonly tracks: MidiTrack[]
    constructor({
        format = 1,
        ppq = 960,
        tracks = [new MidiTrack()],
        bpm,
    }: {
        format?: 0 | 1
        ppq?: number
        tracks?: MidiTrack[]
        bpm?: number
    } = {}) {
        this.format = format
        this.ppq = integer(ppq, 'ppq', 1, 32767)
        this.tracks = tracks
        this.check()
        if (bpm !== undefined)
            this.tracks[0].events.unshift({
                type: 'setTempo',
                tick: 0,
                microsecondsPerBeat: integer(
                    Math.round(6e7 / bpm),
                    'tempo',
                    1,
                    0xffffff,
                ),
            })
    }
    private check() {
        integer(this.format, 'format', 0, 1)
        integer(
            this.tracks.length,
            'track count',
            1,
            this.format === 0 ? 1 : 65535,
        )
    }
    get map() {
        return new TempoMap(
            this.ppq,
            this.tracks.flatMap((track) =>
                track.events.filter(
                    (e) => e.type === 'setTempo' || e.type === 'timeSignature',
                ),
            ),
        )
    }
    time(position: TimePosition, options?: { sampleRate: number }) {
        return this.map.time(position, options)
    }
    static load(options: FileOptions) {
        return read(options, MidiFile.parse)
    }
    static parse(bytes: Uint8Array) {
        const view = new DataView(
            bytes.buffer,
            bytes.byteOffset,
            bytes.byteLength,
        )
        if (
            bytes.length < 14 ||
            view.getUint32(0) !== 0x4d546864 ||
            view.getUint32(4) < 6
        )
            throw Error('Invalid MIDI header')
        let offset = 8 + view.getUint32(4)
        for (let i = 0; i < view.getUint16(10); i++) {
            if (
                offset + 8 > bytes.length ||
                view.getUint32(offset) !== 0x4d54726b
            )
                throw Error('Missing MIDI track ' + i)
            offset += 8 + view.getUint32(offset + 4)
            if (offset > bytes.length) throw Error('Truncated MIDI track ' + i)
        }
        const { header, tracks } = parseMidi(bytes)
        if (header.format === 2 || !header.ticksPerBeat)
            throw Error('Only MIDI Type 0/1 with PPQ timing is supported')
        const file = new MidiFile({
            format: header.format,
            ppq: header.ticksPerBeat,
            tracks: tracks.map((events) => {
                let tick = 0
                if (events.at(-1)?.type !== 'endOfTrack')
                    throw Error('Missing endOfTrack')
                return new MidiTrack(
                    events.map(({ deltaTime, ...e }) => ({
                        ...e,
                        tick: integer(
                            (tick += integer(deltaTime, 'delta', 0, 0xfffffff)),
                            'tick',
                        ),
                    })),
                )
            }),
        })
        void file.map
        return file
    }
    encode() {
        this.check()
        const tracks = this.tracks.map((track) => {
            let last = 0
            const events: MidiEvent[] = track.events.map(({ tick, ...e }) => {
                const deltaTime = integer(tick - last, 'delta', 0, 0xfffffff)
                last = tick
                return { ...e, deltaTime }
            })
            if (events.at(-1)?.type !== 'endOfTrack')
                events.push({ type: 'endOfTrack', deltaTime: 0 })
            return events
        })
        return Uint8Array.from(
            writeMidi({
                header: {
                    format: this.format,
                    numTracks: tracks.length,
                    ticksPerBeat: this.ppq,
                },
                tracks,
            }),
        )
    }
    save(options: FileOptions) {
        return write(options, this.encode())
    }
}
