import {
    AudioProcessor,
    renderPCM,
    audioSettings,
    type AudioOptions,
    type ProcessorOptions,
    type RenderOptions,
} from './renderer.js'
import type { Encoding } from './wav.js'
import { MidiFile, type TimePosition } from './midi.js'
import { ProjectDocument, mix, type ProjectData } from './project.js'
import { resources, type ResourceProvider } from './resources.js'
import { SampleManager } from './samples.js'
import { SfzDocument, type InstrumentDefinition } from './sfz.js'
export interface Diagnostic {
    file: string
    parameter: string
    message: string
}
type Load = { file: string }
export class Song {
    private savedMidi?: Uint8Array
    private holds = new Map<string, Promise<void>>()
    private closed = false
    constructor(
        public document: ProjectDocument,
        readonly midi: MidiFile | undefined,
        readonly instruments: ReadonlyMap<string, InstrumentDefinition>,
        readonly files: readonly string[],
        private provider: ResourceProvider,
        private manager: SampleManager,
        private detach: () => void,
        private defaults: AudioOptions = {},
        existing = false,
    ) {
        if (existing) this.savedMidi = midi?.encode()
    }
    get title() {
        return this.document.data.project.title
    }
    get tracks() {
        return Object.keys(this.document.data.track)
    }
    track(id: string) {
        const tracks = this.document.data.track
        if (!Object.hasOwn(tracks, id)) throw Error('Unknown track ' + id)
        const track = tracks[id]
        const definition = this.instruments.get(id)
        // Keep defaults and compiled definitions out of serialized project data.
        return new Proxy(track, {
            get(target, key) {
                if (key === 'definition') return definition
                return Reflect.get(target, key) ?? Reflect.get(mix(), key)
            },
        }) as typeof track &
            ReturnType<typeof mix> & {
                readonly definition?: InstrumentDefinition
            }
    }
    bus(id: string) {
        const buses = this.document.data.bus
        if (!buses || !Object.hasOwn(buses, id))
            throw Error('Unknown bus ' + id)
        return buses[id]
    }
    get master() {
        return (this.document.data.master ??= {})
    }
    async processor(options: ProcessorOptions = {}) {
        await this.preload()
        const samples = new Map(
            await Promise.all(
                this.files.map(
                    async (file) =>
                        [file, await this.manager.load({ file })] as const,
                ),
            ),
        )
        this.check()
        const { document, midi, instruments, provider } = this
        return new AudioProcessor(
            {
                document,
                midi,
                instruments,
                sample: (id, region) => {
                    const t = document.data.track[id]
                    const file = provider.resolve(
                        t.audio ?? t.instrument!,
                        document.file,
                    )
                    const key =
                        region === undefined
                            ? file
                            : provider.resolve(region, file)
                    const sample = samples.get(key)
                    if (!sample) throw Error('Missing decoded sample ' + key)
                    return sample
                },
            },
            {
                ...this.defaults,
                seed: document.data.project.seed ?? this.defaults.seed,
                ...options,
                panLaw:
                    options.panLaw ??
                    document.data.master?.panLaw ??
                    this.defaults.panLaw,
            },
        )
    }
    async renderToBuffer(options: RenderOptions = {}) {
        return renderPCM(await this.processor(options), options)
    }
    async render({
        file,
        bitDepth = 24,
        ...options
    }: RenderOptions & Encoding & Load) {
        const pcm = await this.renderToBuffer(options)
        await pcm.save({ file, provider: this.provider, bitDepth })
    }
    time(position: TimePosition, options?: { sampleRate: number }) {
        if (!this.midi) throw Error('Time map requires MIDI')
        return this.midi.time(
            position,
            options ?? { sampleRate: this.defaults.sampleRate ?? 44100 },
        )
    }
    private check() {
        if (this.closed) throw Error('Song disposed')
    }
    async preload() {
        this.check()
        for (const file of this.files)
            if (!this.holds.has(file)) {
                this.holds.set(
                    file,
                    this.manager
                        .retain({ file })
                        .then(() => undefined)
                        .catch((error) => {
                            this.holds.delete(file)
                            throw error
                        }),
                )
            }
        await Promise.all(this.holds.values())
    }
    async dispose() {
        if (this.closed) return
        this.closed = true
        this.detach()
        await Promise.all(
            [...this.holds].map(async ([file, p]) => {
                try {
                    await p
                } catch {
                    return
                }
                await this.manager.release({ file })
            }),
        )
        this.holds.clear()
    }
    async save() {
        this.check()
        const { data, file } = this.document
        this.document.stringify()
        if (this.midi && data.project.midi) {
            const encoded = this.midi.encode()
            if (
                !this.savedMidi ||
                encoded.length !== this.savedMidi.length ||
                encoded.some((x, i) => x !== this.savedMidi?.[i])
            ) {
                await this.provider.write(
                    this.provider.resolve(data.project.midi, file),
                    encoded,
                )
                this.savedMidi = encoded
            }
        }
        await this.document.save({ file, provider: this.provider })
    }
    async saveAs({ file }: Load) {
        this.check()
        const provider = this.provider,
            destination = provider.resolve(file)
        if (!/\.toml$/i.test(destination))
            throw Error('Expected .toml destination')
        const data = structuredClone(this.document.data)
        const rebase = (path: string) => {
            const source = provider.resolve(path, this.document.file)
            return provider.relative?.(source, destination) ?? source
        }
        for (const t of Object.values(data.track)) {
            if (t.instrument !== undefined) t.instrument = rebase(t.instrument)
            else t.audio = rebase(t.audio)
        }
        const target = destination.replace(/\.toml$/i, '.mid')
        if (
            (await provider.exists(destination)) ||
            (this.midi && (await provider.exists(target)))
        )
            throw Error('Destination already exists: ' + destination)
        if (this.midi)
            data.project.midi =
                provider.relative?.(target, destination) ?? target
        const copy = new ProjectDocument(data, destination)
        if (this.midi) await this.midi.save({ file: target, provider })
        await copy.save({ file: destination, provider })
        this.document = copy
        this.savedMidi = this.midi?.encode()
    }
}
export class MusicEngine {
    private provider: Promise<ResourceProvider>
    private songs = new Set<Song>()
    private disposed = false
    readonly samples: SampleManager
    private defaults: AudioOptions
    constructor({
        provider,
        ...options
    }: { provider?: ResourceProvider } & AudioOptions = {}) {
        this.defaults = audioSettings(options)
        this.provider = resources(provider)
        this.samples = new SampleManager({ provider })
    }
    private async inspect(
        options: Load,
        source?: { data: ProjectData; midi?: MidiFile },
    ) {
        if (this.disposed) throw Error('MusicEngine disposed')
        const provider = await this.provider,
            file = provider.resolve(options.file)
        const document = source
            ? new ProjectDocument(source.data, file)
            : await ProjectDocument.load({ file, provider })
        const { project, track } = document.data
        const errors: Diagnostic[] = [],
            warnings: string[] = [],
            files = new Set<string>(),
            instruments = new Map<string, InstrumentDefinition>()
        const definitions = new Map<string, InstrumentDefinition>()
        const issue = (file: string, parameter: string, error: unknown) =>
            errors.push({ file, parameter, message: String(error) })
        let midi = source?.midi
        if (project.midi && !midi) {
            try {
                midi = await MidiFile.load({
                    file: provider.resolve(project.midi, file),
                    provider,
                })
            } catch (e) {
                issue(file, 'project.midi', e)
            }
        }
        const check = async (path: string, base: string, key: string) => {
            const resolved = provider.resolve(path, base)
            if (files.has(resolved)) return
            files.add(resolved)
            try {
                if (!(await provider.exists(resolved)))
                    issue(base, key, 'Missing WAV ' + resolved)
            } catch (e) {
                issue(base, key, e)
            }
        }
        for (const [id, t] of Object.entries(track)) {
            const key = 'track.' + id
            if (t.audio !== undefined) {
                await check(t.audio, file, key + '.audio')
                if (t.start && midi && 'bar' in t.start)
                    try {
                        midi.time(t.start)
                    } catch (e) {
                        issue(file, key + '.start', e)
                    }
                continue
            }
            if (midi && t.midi >= midi.tracks.length)
                issue(file, key + '.midi', 'Missing MIDI track ' + t.midi)
            const path = provider.resolve(t.instrument, file)
            try {
                let def = definitions.get(path)
                if (!def) {
                    def = (
                        await SfzDocument.load({ file: path, provider })
                    ).compile()
                    definitions.set(path, def)
                    warnings.push(...def.warnings)
                    await Promise.all(
                        def.regions.map((r) =>
                            check(r.sample, path, 'line ' + r.line + ' sample'),
                        ),
                    )
                }
                instruments.set(id, def)
            } catch (e) {
                issue(file, key + '.instrument', e)
            }
        }
        return {
            provider,
            document,
            midi,
            errors,
            warnings,
            instruments,
            files: [...files],
        }
    }
    async validate(options: Load) {
        try {
            const { errors, warnings } = await this.inspect(options)
            return { valid: !errors.length, errors, warnings }
        } catch (e) {
            return {
                valid: false,
                errors: [
                    {
                        file: options.file,
                        parameter: 'project',
                        message: String(e),
                    },
                ],
                warnings: [] as string[],
            }
        }
    }
    private async open(
        options: Load,
        source?: { data: ProjectData; midi?: MidiFile },
    ) {
        const result = await this.inspect(options, source)
        if (result.errors.length)
            throw Error(
                result.errors
                    .map((e) => e.file + ': ' + e.parameter + ' ' + e.message)
                    .join('\n'),
            )
        if (this.disposed) throw Error('MusicEngine disposed')
        const song = new Song(
            result.document,
            result.midi,
            result.instruments,
            result.files,
            result.provider,
            this.samples,
            () => this.songs.delete(song),
            this.defaults,
            !source?.midi,
        )
        this.songs.add(song)
        return song
    }
    load(options: Load) {
        return this.open(options)
    }
    create({
        file,
        data,
        midi,
    }: Load & { data: ProjectData; midi?: MidiFile }) {
        if (midi && !data.project.midi)
            throw Error('Specify project.midi for the new composition')
        return this.open({ file }, { data, midi })
    }
    async dispose() {
        this.disposed = true
        await Promise.all([...this.songs].map((song) => song.dispose()))
        this.samples.dispose()
    }
}
