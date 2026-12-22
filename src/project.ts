import { compileHarmony, type Harmony, type HarmonyPlan } from './harmony.js'
import { validateSequence, type Pattern, type Sequence } from './generator.js'
import { routing } from './routing.js'
import { validateEffect, type EffectSettings } from './effects.js'
import { checkPanLaw, type PanLaw } from './pan.js'
export type { PanLaw } from './pan.js'
import { parse, stringify } from 'smol-toml'
import { read, write, type FileOptions } from './resources.js'
import type { TimePosition } from './time.js'

/** Project-specific media type identifier for UTF-8 TOML documents. */
export const projectMimeType = 'application/msx+toml'

/** An absolute fader value at a MIDI tick or time in seconds. The curve leads to the next point. */
export type AutomationPoint = { value: number; curve?: 'linear' | 'step' } & (
  { ticks: number; seconds?: never } | { seconds: number; ticks?: never }
)

/** Serializable strip controls. Default gain and balance are neutral and no inserts are enabled by default. */
export interface MixerSettings {
  /** Inserts in signal order, before strip gain and balance. */
  effect?: EffectSettings[]
  /** Parallel post-fader sends to buses. Gain is in dB and defaults to unity. */
  send?: { bus: string; gain?: number }[]
  /** Absolute gain in dB and stereo balance, sampled at the output rate. */
  automation?: { gain?: AutomationPoint[]; pan?: AutomationPoint[] }
  name?: string
  /** Gain in dB, from −120 to +24. Defaults to zero. */
  gain?: number
  /** Stereo balance from −1 (left) to +1 (right). Defaults to center. */
  pan?: number
  mute?: boolean
  solo?: boolean
  /** Destination bus ID. Omitting it routes directly to master. */
  bus?: string
}

/** An audio clip or an SFZ instrument bound to a zero-based MIDI track and optional channel. */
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

/** Version 1 TOML data. Relative resources resolve against the document that refers to them. */
export interface ProjectData {
  mimetype?: typeof projectMimeType
  /** @deprecated Accepted for older v1 inputs only. */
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
    /** Length of the default offline preview for generated projects. Defaults to 16 bars. */
    bars?: number
  }
  harmony?: Record<string, Harmony>
  pattern?: Record<string, Pattern>
  generator?: Record<string, Sequence>
  master?: Omit<MixerSettings, 'bus' | 'solo' | 'send'> & { panLaw?: PanLaw }
  track: Record<string, Track>
  bus?: Record<string, MixerSettings>
}

/** Returns a settings copy with neutral gain, balance, mute and solo defaults. */
export function mix(settings: MixerSettings = {}) {
  return { gain: 0, pan: 0, mute: false, solo: false, ...settings }
}

type Table = Record<string, unknown>

function validate(data: unknown, file: string) {
  function fail(key: string, reason: string): never {
    throw Error(file + ': ' + key + ' ' + reason)
  }

  function table(value: unknown, key: string, allowed?: string[]): Table {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Date)
      fail(key, 'must be a table')
    if (allowed)
      for (const field of Object.keys(value))
        if (!allowed.includes(field)) fail(key + '.' + field, 'unknown or unsupported field')
    return value as Table
  }

  function str(v: unknown, key: string) {
    if (typeof v !== 'string' || !v.trim()) fail(key, 'must be a non-empty string')
  }

  function num(v: unknown, key: string, min = 0, max = Number.MAX_SAFE_INTEGER, int = true) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (int && !Number.isSafeInteger(v)))
      fail(key, 'expected ' + (int ? 'integer ' : '') + min + '..' + max)
  }
  const root = table(data, 'root', [
    'mimetype',
    'format',
    'version',
    'project',
    'track',
    'master',
    'bus',
    'harmony',
    'pattern',
    'generator',
  ])
  if ('mimetype' in root && root.mimetype !== projectMimeType) fail('mimetype', 'expected ' + projectMimeType)
  if ('format' in root && root.format !== 'libmsx') fail('format', 'expected "libmsx"')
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
    'bars',
  ])
  for (const [k, v] of Object.entries(project))
    if (k === 'seed') num(v, 'project.seed', 0, 4294967295)
    else if (k === 'bars') num(v, 'project.bars', 1, 1024)
    else str(v, 'project.' + k)
  const tracks = table(root.track, 'track'),
    buses = table(root.bus ?? {}, 'bus')
  const fields = ['name', 'gain', 'pan', 'mute', 'solo', 'bus', 'effect', 'send', 'automation']

  function mixer(t: Table, key: string) {
    if ('send' in t) {
      if (!Array.isArray(t.send)) fail(key + '.send', 'expected an array')
      const used = new Set<string>()
      for (const [i, value] of t.send.entries()) {
        const path = key + '.send[' + i + ']'
        const send = table(value, path, ['bus', 'gain'])
        if (typeof send.bus !== 'string' || !Object.hasOwn(buses, send.bus)) fail(path + '.bus', 'unknown bus')
        if (used.has(send.bus) || send.bus === t.bus) fail(path + '.bus', 'duplicate destination')
        used.add(send.bus)
        if ('gain' in send) num(send.gain, path + '.gain', -120, 24, false)
      }
    }
    if ('automation' in t) {
      const lanes = table(t.automation, key + '.automation', ['gain', 'pan'])
      for (const [parameter, points] of Object.entries(lanes)) {
        const path = key + '.automation.' + parameter
        if (!Array.isArray(points) || !points.length) fail(path, 'expected a nonempty array')
        let unit: string | undefined
        let last = -1
        for (const [i, entry] of points.entries()) {
          const field = path + '[' + i + ']'
          const point = table(entry, field, ['ticks', 'seconds', 'value', 'curve'])
          unit ??= 'ticks' in point ? 'ticks' : 'seconds'
          if ('ticks' in point === 'seconds' in point || !(unit in point)) fail(field, 'use one consistent time unit')
          if (unit === 'ticks' && !project.midi) fail(field, 'ticks require project.midi')
          num(point[unit], field + '.' + unit, 0, Number.MAX_SAFE_INTEGER, unit === 'ticks')
          const time = point[unit] as number
          if (time <= last) fail(field, 'times must increase')
          last = time
          num(point.value, field + '.value', parameter === 'gain' ? -120 : -1, parameter === 'gain' ? 24 : 1, false)
          if ('curve' in point && point.curve !== 'linear' && point.curve !== 'step')
            fail(field + '.curve', 'expected linear or step')
        }
      }
    }
    if ('effect' in t) {
      if (!Array.isArray(t.effect)) fail(key + '.effect', 'expected an array of tables')
      t.effect.forEach((effect, index) => validateEffect(effect, file + ': ' + key + '.effect[' + index + ']'))
    }
    if ('name' in t) str(t.name, key + '.name')
    if ('gain' in t) num(t.gain, key + '.gain', -120, 24, false)
    if ('pan' in t) num(t.pan, key + '.pan', -1, 1, false)
    for (const f of ['mute', 'solo']) if (f in t && typeof t[f] !== 'boolean') fail(key + '.' + f, 'expected boolean')
    if ('bus' in t && (typeof t.bus !== 'string' || !Object.hasOwn(buses, t.bus)))
      fail(key + '.bus', 'unknown bus ' + t.bus)
  }
  if ('master' in root) {
    const master = table(root.master, 'master', [...fields.slice(0, 4), 'panLaw', 'effect', 'automation'])
    mixer(master, 'master')
    if ('panLaw' in master) checkPanLaw(master.panLaw, file + ': master.panLaw')
  }
  for (const id of [...Object.keys(tracks), ...Object.keys(buses)]) {
    if (!/^[a-zA-Z][\w-]*$/.test(id) || id === 'master' || (Object.hasOwn(tracks, id) && Object.hasOwn(buses, id)))
      fail(id, 'invalid or duplicate ID')
  }
  for (const [id, b] of Object.entries(buses)) mixer(table(b, 'bus.' + id, fields), 'bus.' + id)
  for (const [id, value] of Object.entries(tracks)) {
    const key = 'track.' + id,
      t = table(value, key)
    mixer(t, key)
    if ('audio' in t) {
      table(t, key, [...fields, 'audio', 'start'])
      str(t.audio, key + '.audio')
      if ('start' in t) {
        const pos = table(t.start, key + '.start')
        const units = ['ticks', 'seconds', 'milliseconds', 'frames', 'bar'].filter((u) => u in pos)
        if (units.length !== 1) fail(key + '.start', 'expected one time unit')
        const unit = units[0]
        if (!project.midi && ['ticks', 'bar'].includes(unit)) fail(key + '.start', 'requires project.midi')
        table(
          pos,
          key + '.start',
          unit === 'frames' ? ['frames', 'sampleRate'] : unit === 'bar' ? ['bar', 'beat', 'tick'] : [unit],
        )
        if (unit === 'frames') num(pos.sampleRate, key + '.start.sampleRate', 1)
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
  const plans = new Map<string, HarmonyPlan>()
  for (const [id, value] of Object.entries(table(root.harmony ?? {}, 'harmony'))) {
    const key = 'harmony.' + id
    if (!/^[a-zA-Z][\w-]*$/.test(id)) fail(key, 'invalid harmony ID')
    plans.set(id, compileHarmony(table(value, key, ['root', 'scale', 'chords']) as Harmony, file + ': ' + key))
  }
  const bank = table(root.pattern ?? {}, 'pattern')
  const layers = table(root.generator ?? {}, 'generator')
  if ((Object.keys(bank).length || Object.keys(layers).length) && !project.midi)
    fail('pattern', 'requires project.midi')
  if ('bars' in project && !Object.keys(layers).length) fail('project.bars', 'requires a generator')
  for (const [id, value] of Object.entries(bank)) {
    const key = 'pattern.' + id
    if (!/^[a-zA-Z][\w-]*$/.test(id)) fail(key, 'invalid pattern ID')
    const pattern = table(value, key, ['midi', 'track', 'startBar', 'bars', 'harmony'])
    if ('midi' in pattern) str(pattern.midi, key + '.midi')
    num(pattern.track, key + '.track', 0, 65534)
    if ('startBar' in pattern) num(pattern.startBar, key + '.startBar', 1, 1000000)
    num(pattern.bars, key + '.bars', 1, 1024)
    if ('harmony' in pattern) {
      const plan = plans.get(pattern.harmony as string)
      if (!plan) fail(key + '.harmony', 'unknown harmony ' + pattern.harmony)
      if ((pattern.bars as number) % plan.masks.length) fail(key + '.harmony', 'progression must divide pattern length')
    }
  }
  const columns = new Map<string, number[]>()
  const groups = new Map<string, string>()
  for (const [id, value] of Object.entries(layers)) {
    const key = 'generator.' + id
    if (!Object.hasOwn(tracks, id) || !('instrument' in (tracks[id] as Table)))
      fail(key, 'requires an instrument track')
    const seq = table(value, key, [
      'patterns',
      'weights',
      'changeEvery',
      'fill',
      'fillEvery',
      'shuffle',
      'minIntensity',
      'cycle',
      'variation',
    ]) as unknown as Sequence
    const bars = validateSequence(seq, bank as Record<string, Pattern>, file + ': ' + key)
    if (seq.shuffle) {
      const layout = [seq.patterns.length, bars, seq.changeEvery ?? bars].join('/')
      if (groups.has(seq.shuffle) && groups.get(seq.shuffle) !== layout)
        fail(key + '.shuffle', 'group needs matching pattern count, bars and changeEvery')
      groups.set(seq.shuffle, layout)
      // Compare sounding pitch classes, allowing enharmonic spelling and shorter repeating cycles.
      seq.patterns.forEach((name, index) => {
        const id = (bank[name] as Pattern).harmony
        if (!id) return
        const plan = plans.get(id)!
        const column = seq.shuffle + '/' + index
        const other = columns.get(column)
        if (other)
          for (let bar = 0; bar < bars; bar++) {
            if (other[bar % other.length] !== plan.masks[bar % plan.masks.length])
              fail(key + '.patterns[' + index + ']', 'incompatible shuffle harmony at bar ' + (bar + 1))
          }
        columns.set(column, plan.masks)
      })
    }
  }
  routing(data as ProjectData, file)
}

/** Validated TOML project data, independent of the loaded MIDI and audio assets. */
export class ProjectDocument {
  /** Validates the schema and routing and supplies the format marker for older v1 documents. */
  constructor(
    readonly data: ProjectData,
    readonly file = '<project>',
  ) {
    validate(data, file)
    const { format, ...body } = data
    this.data = { mimetype: projectMimeType, ...body }
  }

  /** Reads UTF-8 TOML text and validates project fields without accessing referenced files. */
  static parse({ text, file }: { text: string; file?: string }) {
    try {
      return new ProjectDocument(parse(text) as unknown as ProjectData, file)
    } catch (error) {
      throw Error((file ?? '<project>') + ': ' + String(error), {
        cause: error,
      })
    }
  }

  /** Reads and validates just the project document through the chosen provider. */
  static load(options: FileOptions) {
    return read(options, (b) =>
      ProjectDocument.parse({
        text: new TextDecoder().decode(b),
        file: options.file,
      }),
    )
  }

  /** Revalidates and serializes the current data. Source comments and layout are discarded. */
  stringify() {
    validate(this.data, this.file)
    const { format, mimetype = projectMimeType, version, ...body } = this.data
    return stringify({ mimetype, version, ...body })
  }

  /** Exports TOML only. Relative references are written as stored, without rebasing. */
  save(options: FileOptions) {
    return write(options, this.stringify())
  }
}
