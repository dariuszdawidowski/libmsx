import { Performance } from './variation.js'
import {
  Generator,
  checkMeter,
  extractPattern,
  phrase,
  type Clip,
  type Phrase,
  type Cue,
  type Sequence,
} from './generator.js'
import { integer } from './time.js'
import { WebAudioBackend, type PlaybackOptions, type AudioBackend } from './backend.js'
import { Transport, type LoopRange, type Key } from './transport.js'
import type { LiveData } from './live.js'
import { renderPCM } from './offline.js'
import {
  AudioProcessor,
  audioSettings,
  type AudioOptions,
  type ProcessorOptions,
  type RenderOptions,
} from './renderer.js'
import type { AudioSample, Encoding } from './wav.js'
import { MidiFile, MidiTrack, type Event, type TimePosition } from './midi.js'
import { ProjectDocument, mix, type ProjectData } from './project.js'
import { resources, type ResourceProvider } from './resources.js'
import { SampleManager } from './samples.js'
import { SfzDocument, type InstrumentDefinition } from './sfz.js'

/** A project or asset error with the referring file and the field that triggered it. */
export interface Diagnostic {
  file: string
  parameter: string
  message: string
}

/** Export one WAV per track or named group. Shared inserts are skipped by default. */
export type StemOptions = RenderOptions &
  Encoding & {
    directory: string
    groups?: Record<string, string[]>
    sharedEffects?: boolean
  }

type Load = { file: string }

/** Engine-wide defaults. A provider and backend are selected lazily when omitted. */
export type EngineOptions = AudioOptions & PlaybackOptions & { provider?: ResourceProvider }

/** A project location and optional session seed overriding the project seed. */
export type LoadOptions = Load & { seed?: number }

/** Bind an in-memory project to its future save location without writing files. */
export type CreateOptions = Load & { data: ProjectData; midi?: MidiFile; seed?: number }

/** File destination and PCM settings for Song.render. */
export type WavRenderOptions = RenderOptions & Encoding & Load

/** Diagnostics returned by MusicEngine.validate before decoding the sample bank. */
export interface ValidationResult {
  valid: boolean
  errors: Diagnostic[]
  warnings: string[]
}

/** A loaded arrangement with editable settings and shared sample references owned by its engine. */
export class Song {
  /** UI clock and controls for this arrangement. No device opens until prepare or play. */
  readonly transport: Transport
  /** Include note transformations in newly prepared sessions and exports. Rest steps stay active. */
  variations = true

  private cues: Cue[] = []
  private sessionSeed?: number
  private savedMidi?: Uint8Array
  private holds = new Map<string, Promise<void>>()
  private closed = false

  /** Binds resolved assets to the project. Applications normally use MusicEngine.load or MusicEngine.create. */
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
    playback: PlaybackOptions = {},
    private bank: Record<string, Clip> = {},
    seed?: number,
  ) {
    if (seed !== undefined || Object.keys(document.data.generator ?? {}).length) {
      this.sessionSeed = integer(
        seed ?? document.data.project.seed ?? defaults.seed ?? Math.floor(Math.random() * 4294967296),
        'seed',
        0,
        0xffffffff,
      )
    }
    this.transport = new Transport(
      playback.backend ?? new WebAudioBackend(),
      (rate) => this.liveData(rate),
      midi?.map,
      playback.calibration?.offset.milliseconds,
    )
    if (existing) this.savedMidi = midi?.encode()
  }

  private sequenceSettings(sequence: Sequence): Sequence {
    return {
      ...sequence,
      variation: undefined,
      cycle: sequence.cycle?.map((step) => (step === 'rest' ? 'rest' : 'original')),
    }
  }

  private arrangement() {
    const data = this.document.data
    if (this.variations || !data.generator) return data
    return {
      ...data,
      generator: Object.fromEntries(
        Object.entries(data.generator).map(([id, seq]) => [id, this.sequenceSettings(seq)]),
      ),
    }
  }

  /** Optional project title, independent of the file name. */
  get title() {
    return this.document.data.project.title
  }

  /** Track IDs in project order, including audio tracks. */
  get tracks() {
    return Object.keys(this.document.data.track)
  }

  private controls<T extends object>(target: T, id: string) {
    return new Proxy(target, {
      set: (object, key, value) => {
        if (key === 'gain' || key === 'pan' || key === 'mute' || key === 'solo') {
          if (key === 'gain' || key === 'pan') {
            if (!Number.isFinite(value) || value < (key === 'gain' ? -120 : -1) || value > (key === 'gain' ? 24 : 1))
              throw RangeError('Invalid ' + key)
          } else if (typeof value !== 'boolean') throw TypeError('Invalid ' + key)
          this.transport.mix(id, { [key]: value })
        }
        return Reflect.set(object, key, value)
      },
    })
  }

  /** Returns a writable view of a track with mixer defaults and its compiled instrument, if any. */
  track(id: string) {
    const tracks = this.document.data.track
    if (!Object.hasOwn(tracks, id)) throw Error('Unknown track ' + id)
    const track = tracks[id]
    const definition = this.instruments.get(id)
    // Keep defaults and compiled definitions out of serialized project data.
    return new Proxy(this.controls(track, id), {
      get(target, key) {
        if (key === 'definition') return definition
        return Reflect.get(target, key) ?? Reflect.get(mix(), key)
      },
    }) as typeof track &
      ReturnType<typeof mix> & {
        readonly definition?: InstrumentDefinition
      }
  }

  /** Access the underlying SMF track. Project tracks sharing a MIDI index share edits. */
  sequence({ track }: { track: string }) {
    const index = this.track(track).midi
    if (index === undefined || !this.midi) throw Error('Not a MIDI track: ' + track)
    return this.midi.tracks[index]
  }

  /** Returns the editable settings of an existing bus. Unknown IDs throw. */
  bus(id: string) {
    const buses = this.document.data.bus
    if (!buses || !Object.hasOwn(buses, id)) throw Error('Unknown bus ' + id)
    return this.controls(buses[id], id)
  }

  /** Returns the master settings, creating the table on first access. */
  get master() {
    return this.controls((this.document.data.master ??= {}), 'master')
  }

  private async liveData(sampleRate: number): Promise<LiveData> {
    await this.preload()
    this.check()
    const { document, provider, midi, instruments } = this
    new ProjectDocument(document.data, document.file)
    const samples = new Map<string, Map<string, AudioSample>>()
    for (const [id, t] of Object.entries(document.data.track)) {
      const path = provider.resolve(t.audio ?? t.instrument!, document.file)
      const bank = new Map<string, AudioSample>()
      if (t.audio !== undefined) bank.set('', await this.manager.load({ file: path }))
      else
        for (const r of instruments.get(id)!.regions)
          if (!bank.has(r.sample))
            bank.set(r.sample, await this.manager.load({ file: provider.resolve(r.sample, path) }))
      samples.set(id, bank)
    }
    return {
      data: structuredClone(this.arrangement()),
      patterns: this.bank,
      cues: this.cues,
      midi: midi ? { ppq: midi.ppq, tracks: midi.tracks.map((t) => ({ events: t.events })) } : undefined,
      instruments,
      samples,
      options: {
        ...this.defaults,
        sampleRate,
        blockSize: Math.max(128, this.defaults.blockSize ?? 256),
        seed: this.seed,
        panLaw: document.data.master?.panLaw ?? this.defaults.panLaw,
      },
    }
  }

  /** Effective seed shared by live choices, offline renders and generated MIDI. */
  get seed() {
    return this.sessionSeed ?? this.document.data.project.seed ?? this.defaults.seed ?? 0
  }

  /** Set a shuffle group at a phrase boundary. Omitted section resumes automatic selection.
   * Intensity defaults to one. Returns the scheduled cue. Later calls at the same bar replace it.
   */
  adapt({
    group,
    section = 'auto',
    intensity = 1,
    bar,
  }: {
    group: string
    section?: number | 'auto'
    intensity?: number
    bar?: number
  }): Cue {
    this.check()
    const seq = Object.values(this.document.data.generator ?? {}).find((s) => s.shuffle === group)
    if (!group || !seq || !this.midi) throw Error('Unknown shuffle group ' + group)
    if (section !== 'auto') integer(section, 'section', 1, seq.patterns.length)
    if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) throw Error('Expected intensity in 0..1')
    const length = this.bank[seq.patterns[0]].bars
    // Allow time for the message to reach the worklet before it selects a new clip.
    const next = this.transport.nextPhrase({ bars: length })
    const start = integer(bar ?? next, 'bar', next)
    if ((start - 1) % length) throw Error('Expected a phrase boundary every ' + length + ' bars')
    const cue = { group, section, intensity, bar: start }
    const cues = [...this.cues.filter((c) => c.group !== group || c.bar !== start), cue].sort((a, b) => a.bar - b.bar)
    this.transport.schedule(cues)
    this.cues = cues
    return { ...cue }
  }

  /** Discard session cues while stopped. Source project and MIDI remain unchanged. */
  clearCues() {
    this.check()
    if (this.transport.state !== 'stopped') throw Error('Stop before clearing cues')
    this.transport.schedule([])
    this.cues = []
  }

  /** Inspect a generated phrase at a one-based bar without moving the audio clock. Event ticks are absolute. */
  phrase({ track, bar }: { track: string; bar: number }): Phrase {
    this.check()
    const sequences = this.arrangement().generator
    if (!this.midi || !sequences || !Object.hasOwn(sequences, track)) throw Error('Unknown generator ' + track)
    const layer = new Generator({ sequence: sequences[track], bank: this.bank, track, seed: this.seed })
    layer.schedule({ cues: this.cues })
    const phrase = layer.perform({ bar, bank: this.bank, ppq: this.midi.ppq })
    const base = (phrase.startBar - 1) * 4 * this.midi.ppq
    const channel = this.document.data.track[track].channel
    phrase.events = phrase.events.filter((e) => 'channel' in e && (channel === undefined || channel === e.channel))
    for (const event of phrase.events) event.tick += base
    return phrase
  }

  /** Materialize a finite Type 1 arrangement with a conductor and one track per instrument. */
  generate({ bars = this.document.data.project.bars ?? 16, seed = this.seed }: { bars?: number; seed?: number } = {}) {
    this.check()
    const midi = this.midi,
      data = this.arrangement()
    if (!midi || !Object.keys(data.generator ?? {}).length) throw Error('Expected a pattern project')
    const length = integer(bars, 'bars', 1, 1024) * 4 * midi.ppq
    const conductor: Event[] = midi.tracks.flatMap((track) =>
      track.events
        .filter((e) => e.tick < length && (e.type === 'setTempo' || e.type === 'timeSignature'))
        .map((e) => ({ ...e })),
    )
    conductor.sort((a, b) => a.tick - b.tick)
    conductor.push({ type: 'endOfTrack', tick: length })
    const tracks = [new MidiTrack(conductor)]
    for (const [id, t] of Object.entries(data.track)) {
      if (t.midi === undefined) continue
      const events: Event[] = [{ type: 'trackName', tick: 0, text: id }]
      const sequence = data.generator && Object.hasOwn(data.generator, id) ? data.generator[id] : undefined
      const layer = sequence ? new Generator({ sequence, bank: this.bank, track: id, seed }) : undefined
      layer?.schedule({ cues: this.cues })
      const performance = sequence ? new Performance(this.bank, sequence, id, seed, midi.ppq) : undefined
      for (let offset = 0; offset < bars; offset += layer?.bars ?? bars) {
        const base = offset * 4 * midi.ppq
        const remaining = bars - offset
        const clip = layer
          ? performance!.select(layer.pick({ bar: offset + 1 }), offset / layer.bars, layer.active({ bar: offset + 1 }))
          : undefined
        const entries: Clip['events'] =
          clip && clip.bars <= remaining
            ? clip.events
            : phrase(clip ? clip.events.map((item) => item.event) : midi.tracks[t.midi].events, 0, remaining, midi.ppq)
                .events
        for (const { event } of entries)
          if ('channel' in event && (t.channel === undefined || event.channel === t.channel))
            events.push({ ...event, tick: base + event.tick })
      }
      events.push({ type: 'endOfTrack', tick: length })
      tracks.push(new MidiTrack(events))
    }
    return new MidiFile({ ppq: midi.ppq, tracks })
  }

  /** Initialize live output and pads from a user gesture without starting the sequencer. */
  prepare() {
    return this.transport.prepare()
  }

  /** Start live playback at a musical or physical position. Set a session seed before preparation. */
  async play({ start, seed }: { start?: TimePosition; seed?: number } = {}) {
    if (seed !== undefined) {
      if (this.transport.ready && seed !== this.seed) throw Error('Choose a seed before preparing playback')
      this.sessionSeed = integer(seed, 'seed', 0, 0xffffffff)
    }
    await this.transport.play({ start })
  }

  /** Freeze the current playhead. */
  pause() {
    this.transport.pause()
  }

  /** Resume a paused song. */
  resume() {
    this.transport.resume()
  }

  /** Silence all voices and reset the playhead. */
  stop() {
    this.transport.stop()
  }

  /** Jump to a position without changing the source MIDI. */
  seek(position: TimePosition) {
    this.transport.seek(position)
  }

  /** Repeat the full arrangement or a half-open range. */
  loop(range?: LoopRange) {
    this.transport.setLoop(range)
  }

  /** Remove the current loop. */
  unloop() {
    this.transport.clearLoop()
  }

  /** Play a percussive hit on an existing SFZ track. */
  trigger({ track, quantize, ...key }: Key & { track: string; quantize?: false | { ticks: number } }) {
    if (!this.instruments.has(track)) throw Error('Unknown instrument ' + track)
    this.transport.input(track, key, 'trigger', quantize)
  }

  /** Start a held key on an existing SFZ track. */
  noteOn({ track, ...key }: Key & { track: string }) {
    if (!this.instruments.has(track)) throw Error('Unknown instrument ' + track)
    this.transport.input(track, key, 'noteOn')
  }

  /** Release the oldest matching key on the channel. */
  noteOff({ track, ...key }: Key & { track: string }) {
    if (!this.instruments.has(track)) throw Error('Unknown instrument ' + track)
    this.transport.input(track, key, 'noteOff')
  }

  /** Preloads samples and snapshots the schedule and mixer for a new forward-only render. */
  async processor(options: ProcessorOptions = {}) {
    await this.preload()
    const samples = new Map(
      await Promise.all(this.files.map(async (file) => [file, await this.manager.load({ file })] as const)),
    )
    this.check()
    const { document, midi, instruments, provider } = this
    new ProjectDocument(document.data, document.file)
    return new AudioProcessor(
      {
        document: { data: this.arrangement() },
        midi,
        patterns: this.bank,
        cues: this.cues,
        instruments,
        sample: (id, region) => {
          const t = document.data.track[id]
          const file = provider.resolve(t.audio ?? t.instrument!, document.file)
          const key = region === undefined ? file : provider.resolve(region, file)
          const sample = samples.get(key)
          if (!sample) throw Error('Missing decoded sample ' + key)
          return sample
        },
      },
      {
        ...this.defaults,
        seed: this.seed,
        ...options,
        panLaw: options.panLaw ?? document.data.master?.panLaw ?? this.defaults.panLaw,
      },
    )
  }

  /** Renders a fresh stereo mix in memory. The prefix before the requested start establishes voice and DSP state. */
  async renderToBuffer(options: RenderOptions = {}) {
    return renderPCM(await this.processor(options), options)
  }

  /** Writes a stereo WAV through the project provider, overwriting the destination. Defaults to 24-bit PCM. */
  async render({ file, bitDepth = 24, ...options }: WavRenderOptions) {
    const pcm = await this.renderToBuffer(options)
    await pcm.save({ file, provider: this.provider, bitDepth })
  }

  /** Render aligned WAVs sequentially to bound peak memory. Existing destination files are overwritten. */
  async renderStems({ directory, groups, tracks, sharedEffects = false, ...options }: StemOptions) {
    this.check()
    if (!directory.trim() || (groups && tracks)) throw Error('Specify a directory and either groups or tracks')
    const stems = groups ? Object.entries(groups) : (tracks ?? this.tracks).map((id) => [id, [id]] as const)
    if (!stems.length) throw Error('Empty stem selection')
    const names = new Set<string>()
    const jobs = stems.map(([name, ids]) => {
      if (!/^[a-zA-Z][\w-]*$/.test(name) || names.has(name.toLowerCase()))
        throw Error('Invalid or duplicate stem ' + name)
      names.add(name.toLowerCase())
      if (!ids.length || ids.some((id) => !Object.hasOwn(this.document.data.track, id)))
        throw Error('Invalid tracks for stem ' + name)
      const file = this.provider.resolve(directory.replace(/[/\\]+$/, '') + '/' + name + '.wav')
      if (this.files.includes(file)) throw Error('Stem would overwrite a source sample: ' + file)
      return { file, tracks: [...ids] }
    })
    await this.provider.mkdir?.(directory)
    for (const job of jobs) await this.render({ ...options, ...job, sharedEffects })
    return jobs.map((job) => job.file)
  }

  /** Converts a position on the MIDI timeline using the engine sample rate unless overridden. */
  time(position: TimePosition, options?: { sampleRate: number }): ReturnType<MidiFile['time']>
  time(position: { timestamp: number }): ReturnType<Transport['time']>
  time(position: TimePosition | { timestamp: number }, options?: { sampleRate: number }) {
    if ('timestamp' in position) return this.transport.time(position)
    if (!this.midi) throw Error('Time map requires MIDI')
    return this.midi.time(position, options ?? { sampleRate: this.defaults.sampleRate ?? 44100 })
  }

  private check() {
    if (this.closed) throw Error('Song disposed')
  }

  /** Pins each distinct WAV in the shared cache until disposal. Repeated calls reuse pending loads. */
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

  /** Detaches the song and releases its sample references after outstanding loads settle. */
  async dispose() {
    if (this.closed) return
    this.closed = true
    this.detach()
    await this.transport.dispose()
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

  /** Writes changed MIDI and the current TOML in place. Shared instruments and samples remain untouched. */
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
        await this.provider.write(this.provider.resolve(data.project.midi, file), encoded)
        this.savedMidi = encoded
      }
    }
    await this.document.save({ file, provider: this.provider })
  }

  /** Writes a new project and adjacent MIDI, rebases shared assets and switches to the new paths on success. */
  async saveAs({ file }: Load) {
    this.check()
    const provider = this.provider,
      destination = provider.resolve(file)
    if (!/\.msx$/i.test(destination)) throw Error('Expected .msx destination')
    const data = structuredClone(this.document.data)

    const rebase = (path: string) => {
      const source = provider.resolve(path, this.document.file)
      return provider.relative?.(source, destination) ?? source
    }
    for (const t of Object.values(data.track)) {
      if (t.instrument !== undefined) t.instrument = rebase(t.instrument)
      else t.audio = rebase(t.audio)
    }
    for (const pattern of Object.values(data.pattern ?? {})) if (pattern.midi) pattern.midi = rebase(pattern.midi)
    const target = destination.replace(/\.msx$/i, '.mid')
    if ((await provider.exists(destination)) || (this.midi && (await provider.exists(target))))
      throw Error('Destination already exists: ' + destination)
    if (this.midi) data.project.midi = provider.relative?.(target, destination) ?? target
    const copy = new ProjectDocument(data, destination)
    if (this.midi) await this.midi.save({ file: target, provider })
    await copy.save({ file: destination, provider })
    this.document = copy
    this.savedMidi = this.midi?.encode()
  }
}

/** Owns project lifetimes, audio defaults and a sample cache shared across songs. */
export class MusicEngine {
  private provider: Promise<ResourceProvider>
  private songs = new Set<Song>()
  private disposed = false
  /** Shared PCM cache. Treat returned channel data as read-only. */
  readonly samples: SampleManager
  private defaults: AudioOptions
  private playback: PlaybackOptions & { backend: AudioBackend }
  private instruments = new Set<Instrument>()

  /** Selects the platform provider and validates audio defaults without opening an audio device. */
  constructor({ provider, backend, latency, calibration, ...options }: EngineOptions = {}) {
    this.playback = {
      backend: backend ?? new WebAudioBackend({ sampleRate: options.sampleRate, latency }),
      calibration,
    }
    this.defaults = { ...audioSettings(options), seed: options.seed }
    this.provider = resources(provider)
    this.samples = new SampleManager({ provider })
  }

  private async inspect(options: Load, source?: { data: ProjectData; midi?: MidiFile }) {
    if (this.disposed) throw Error('MusicEngine disposed')
    const provider = await this.provider,
      file = provider.resolve(options.file)
    const document = source ? new ProjectDocument(source.data, file) : await ProjectDocument.load({ file, provider })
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

    const bank: Record<string, Clip> = Object.create(null)
    if (midi && document.data.pattern) {
      const sources = new Map<string, MidiFile>()
      if (project.midi) sources.set(provider.resolve(project.midi, file), midi)
      try {
        checkMeter(midi)
      } catch (error) {
        issue(file, 'project.midi', error)
      }
      for (const [id, pattern] of Object.entries(document.data.pattern)) {
        try {
          const key = provider.resolve(pattern.midi ?? project.midi!, file)
          let input = sources.get(key)
          if (!input) {
            input = await MidiFile.load({ file: key, provider })
            sources.set(key, input)
          }
          bank[id] = extractPattern({
            midi: input,
            pattern,
            ppq: midi.ppq,
            harmony: pattern.harmony ? document.data.harmony?.[pattern.harmony] : undefined,
          })
        } catch (error) {
          issue(file, 'pattern.' + id, error)
        }
      }
    }

    const check = async (path: string, base: string, key: string) => {
      const resolved = provider.resolve(path, base)
      if (files.has(resolved)) return
      files.add(resolved)
      try {
        if (!(await provider.exists(resolved))) issue(base, key, 'Missing WAV ' + resolved)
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
      if (midi && t.midi >= midi.tracks.length) issue(file, key + '.midi', 'Missing MIDI track ' + t.midi)
      const path = provider.resolve(t.instrument, file)
      try {
        let def = definitions.get(path)
        if (!def) {
          def = (await SfzDocument.load({ file: path, provider })).compile()
          definitions.set(path, def)
          warnings.push(...def.warnings)
          await Promise.all(def.regions.map((r) => check(r.sample, path, 'line ' + r.line + ' sample')))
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
      bank,
    }
  }

  /** Checks project references and WAV existence without decoding audio. Returns errors and SFZ warnings. */
  async validate(options: Load): Promise<ValidationResult> {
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

  private async open(options: LoadOptions, source?: { data: ProjectData; midi?: MidiFile }) {
    const result = await this.inspect(options, source)
    if (result.errors.length)
      throw Error(result.errors.map((e) => e.file + ': ' + e.parameter + ' ' + e.message).join('\n'))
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
      this.playback,
      result.bank,
      options.seed,
    )
    this.songs.add(song)
    return song
  }

  /** Load project resources and snapshot MIDI phrases. A supplied seed overrides the generated session seed. */
  load(options: LoadOptions) {
    return this.open(options)
  }

  /** Binds project data to a destination without writing files. Supplied MIDI requires a project MIDI path. */
  async create({ file, data, midi, seed }: CreateOptions) {
    if (midi && !data.project.midi) throw Error('Specify project.midi for the new composition')
    return this.open({ file, seed }, { data, midi })
  }

  /** Prepare a standalone SFZ instrument, including its output and sample bank. */
  async instrument({ file }: Load) {
    if (this.disposed) throw Error('MusicEngine disposed')
    const pins = new Map<string, Promise<AudioSample>>()
    const transport = new Transport(
      this.playback.backend,
      async (rate) => {
        const provider = await this.provider
        const path = provider.resolve(file)
        const definition = (await SfzDocument.load({ file: path, provider })).compile()
        const bank = new Map<string, AudioSample>()
        for (const r of definition.regions)
          if (!bank.has(r.sample)) {
            const key = provider.resolve(r.sample, path)
            if (!pins.has(key)) pins.set(key, this.samples.retain({ file: key }))
            bank.set(r.sample, await pins.get(key)!)
          }
        return {
          data: { version: 1, project: {}, track: { live: { instrument: path, midi: 0 } } },
          midi: { ppq: 960, tracks: [{ events: [] }] },
          instruments: new Map([['live', definition]]),
          samples: new Map([['live', bank]]),
          options: { ...this.defaults, sampleRate: rate, blockSize: Math.max(128, this.defaults.blockSize ?? 256) },
        }
      },
      undefined,
    )
    const instrument = new Instrument(transport, async () => {
      if (!this.instruments.delete(instrument)) return
      for (const [key, pending] of pins) {
        if (await pending.catch(() => undefined)) await this.samples.release({ file: key })
      }
      pins.clear()
    })
    this.instruments.add(instrument)
    try {
      await transport.prepare()
      return instrument
    } catch (error) {
      await instrument.dispose()
      throw error
    }
  }

  /** Device latency estimates in seconds, available after opening live audio. */
  stats() {
    return this.playback.backend.stats()
  }

  /** Disposes all open songs and clears the shared cache. Further loads are rejected. */
  async dispose() {
    this.disposed = true
    await Promise.all([...this.songs].map((song) => song.dispose()))
    await Promise.all([...this.instruments].map((i) => i.dispose()))
    this.samples.dispose()
    await this.playback.backend.dispose()
  }
}

/** A prepared standalone SFZ instrument with an independent voice pool. */
export class Instrument {
  constructor(
    private transport: Transport,
    private detach: () => Promise<void>,
  ) {}

  /** Audition a single pad, normally a one-shot region. */
  trigger(key: Key) {
    this.transport.input('live', key, 'trigger')
  }

  /** Start a key with optional velocity and zero-based channel. */
  noteOn(key: Key) {
    this.transport.input('live', key, 'noteOn')
  }

  /** Release the oldest matching key. */
  noteOff(key: Key) {
    this.transport.input('live', key, 'noteOff')
  }

  /** Disconnect this instrument from the engine output. */
  async dispose() {
    await this.transport.dispose()
    await this.detach()
  }
}
