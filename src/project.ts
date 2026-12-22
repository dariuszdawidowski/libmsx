import { validateEffect, type EffectSettings } from './effects.js'
import { checkPanLaw, type PanLaw } from './pan.js'
export type { PanLaw } from './pan.js'
import { parse, stringify } from 'smol-toml'
import { read, write, type FileOptions } from './resources.js'
import type { TimePosition } from './time.js'
export interface MixerSettings {
    effect?: EffectSettings[]
    name?: string
    gain?: number
    pan?: number
    mute?: boolean
    solo?: boolean
    bus?: string
}
export type Track = MixerSettings &
    (
        | {
              instrument: string
              midi: number
              channel?: number
              audio?: never
              start?: never
          }
        | {
              audio: string
              start?: TimePosition
              instrument?: never
              midi?: never
              channel?: never
          }
    )
export interface ProjectData {
    format?: 'libmsx'
    version: 1
    project: {
        title?: string
        artist?: string
        genre?: string
        album?: string
        description?: string
        copyright?: string
        seed?: number
        midi?: string
    }
    master?: Omit<MixerSettings, 'bus' | 'solo'> & { panLaw?: PanLaw }
    track: Record<string, Track>
    bus?: Record<string, MixerSettings>
}
export function mix(settings: MixerSettings = {}) {
    return { gain: 0, pan: 0, mute: false, solo: false, ...settings }
}
type Table = Record<string, unknown>
function validate(data: unknown, file: string) {
    function fail(key: string, reason: string): never {
        throw Error(file + ': ' + key + ' ' + reason)
    }
    function table(value: unknown, key: string, allowed?: string[]): Table {
        if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            value instanceof Date
        )
            fail(key, 'must be a table')
        if (allowed)
            for (const field of Object.keys(value))
                if (!allowed.includes(field))
                    fail(key + '.' + field, 'unknown or unsupported field')
        return value as Table
    }
    function str(v: unknown, key: string) {
        if (typeof v !== 'string' || !v.trim())
            fail(key, 'must be a non-empty string')
    }
    function num(
        v: unknown,
        key: string,
        min = 0,
        max = Number.MAX_SAFE_INTEGER,
        int = true,
    ) {
        if (
            typeof v !== 'number' ||
            !Number.isFinite(v) ||
            v < min ||
            v > max ||
            (int && !Number.isSafeInteger(v))
        )
            fail(key, 'expected ' + (int ? 'integer ' : '') + min + '..' + max)
    }
    const root = table(data, 'root', [
        'format',
        'version',
        'project',
        'track',
        'master',
        'bus',
    ])
    if ('format' in root && root.format !== 'libmsx')
        fail('format', 'expected "libmsx"')
    if (root.version !== 1) fail('version', 'expected 1')
    const project = table(root.project, 'project', [
        'title',
        'artist',
        'album',
        'genre',
        'description',
        'copyright',
        'midi',
        'seed',
    ])
    for (const [k, v] of Object.entries(project))
        if (k === 'seed') num(v, 'project.seed', 0, 4294967295)
        else str(v, 'project.' + k)
    const tracks = table(root.track, 'track'),
        buses = table(root.bus ?? {}, 'bus')
    const fields = ['name', 'gain', 'pan', 'mute', 'solo', 'bus', 'effect']
    function mixer(t: Table, key: string) {
        if ('effect' in t) {
            if (!Array.isArray(t.effect))
                fail(key + '.effect', 'expected an array of tables')
            t.effect.forEach((effect, index) =>
                validateEffect(
                    effect,
                    file + ': ' + key + '.effect[' + index + ']',
                ),
            )
        }
        if ('name' in t) str(t.name, key + '.name')
        if ('gain' in t) num(t.gain, key + '.gain', -120, 24, false)
        if ('pan' in t) num(t.pan, key + '.pan', -1, 1, false)
        for (const f of ['mute', 'solo'])
            if (f in t && typeof t[f] !== 'boolean')
                fail(key + '.' + f, 'expected boolean')
        if (
            'bus' in t &&
            (typeof t.bus !== 'string' || !Object.hasOwn(buses, t.bus))
        )
            fail(key + '.bus', 'unknown bus ' + t.bus)
    }
    if ('master' in root) {
        const master = table(root.master, 'master', [
            ...fields.slice(0, 4),
            'panLaw',
            'effect',
        ])
        mixer(master, 'master')
        if ('panLaw' in master)
            checkPanLaw(master.panLaw, file + ': master.panLaw')
    }
    for (const id of [...Object.keys(tracks), ...Object.keys(buses)]) {
        if (
            !/^[a-zA-Z][\w-]*$/.test(id) ||
            id === 'master' ||
            (Object.hasOwn(tracks, id) && Object.hasOwn(buses, id))
        )
            fail(id, 'invalid or duplicate ID')
    }
    for (const [id, b] of Object.entries(buses))
        mixer(table(b, 'bus.' + id, fields), 'bus.' + id)
    const done = new Set<string>()
    for (const id of Object.keys(buses)) {
        const path = new Set<string>()
        let next: string | undefined = id
        while (next && !done.has(next)) {
            if (path.has(next)) fail('bus.' + next + '.bus', 'routing cycle')
            path.add(next)
            next = (buses[next] as MixerSettings).bus
        }
        for (const name of path) done.add(name)
    }
    for (const [id, value] of Object.entries(tracks)) {
        const key = 'track.' + id,
            t = table(value, key)
        mixer(t, key)
        if ('audio' in t) {
            table(t, key, [...fields, 'audio', 'start'])
            str(t.audio, key + '.audio')
            if ('start' in t) {
                const pos = table(t.start, key + '.start')
                const units = [
                    'ticks',
                    'seconds',
                    'milliseconds',
                    'frames',
                    'bar',
                ].filter((u) => u in pos)
                if (units.length !== 1)
                    fail(key + '.start', 'expected one time unit')
                const unit = units[0]
                if (!project.midi && ['ticks', 'bar'].includes(unit))
                    fail(key + '.start', 'requires project.midi')
                table(
                    pos,
                    key + '.start',
                    unit === 'frames'
                        ? ['frames', 'sampleRate']
                        : unit === 'bar'
                          ? ['bar', 'beat', 'tick']
                          : [unit],
                )
                if (unit === 'frames')
                    num(pos.sampleRate, key + '.start.sampleRate', 1)
                for (const [k, v] of Object.entries(pos))
                    num(
                        v,
                        key + '.start.' + k,
                        ['bar', 'beat', 'sampleRate'].includes(k) ? 1 : 0,
                        Number.MAX_SAFE_INTEGER,
                        !['seconds', 'milliseconds'].includes(k),
                    )
            }
        } else {
            table(t, key, [...fields, 'instrument', 'midi', 'channel'])
            if (!project.midi) fail(key + '.midi', 'requires project.midi')
            str(t.instrument, key + '.instrument')
            num(t.midi, key + '.midi', 0, 65534)
            if ('channel' in t) num(t.channel, key + '.channel', 0, 15)
        }
    }
}
export class ProjectDocument {
    constructor(
        readonly data: ProjectData,
        readonly file = '<project>',
    ) {
        validate(data, file)
        this.data = { format: 'libmsx', ...data }
    }
    static parse({ text, file }: { text: string; file?: string }) {
        try {
            return new ProjectDocument(
                parse(text) as unknown as ProjectData,
                file,
            )
        } catch (error) {
            throw Error((file ?? '<project>') + ': ' + String(error), {
                cause: error,
            })
        }
    }
    static load(options: FileOptions) {
        return read(options, (b) =>
            ProjectDocument.parse({
                text: new TextDecoder().decode(b),
                file: options.file,
            }),
        )
    }
    stringify() {
        validate(this.data, this.file)
        const { format = 'libmsx', version, ...body } = this.data
        return stringify({ format, version, ...body })
    }
    save(options: FileOptions) {
        return write(options, this.stringify())
    }
}
