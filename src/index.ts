export {
  Generator,
  compileHarmony,
  pitches,
  type Harmony,
  type HarmonyPlan,
  extractPattern,
  type Pattern,
  type Sequence,
  type Variation,
  type PhraseMode,
  type Clip,
  type Phrase,
  type Cue,
} from './generator.js'
export {
  MidiFile,
  MidiTrack,
  TempoMap,
  type Note,
  type Event,
  type Selection,
  type Groove,
  type TimePosition,
} from './midi.js'
export {
  ProjectDocument,
  projectMimeType,
  mix,
  type PanLaw,
  type AutomationPoint,
  type MixerSettings,
  type Track,
  type ProjectData,
} from './project.js'
export { MemoryProvider, resources, read, write, type ResourceProvider, type FileOptions } from './resources.js'
export { SampleManager } from './samples.js'
export { SfzDocument, type Opcode, type Header, type Region, type InstrumentDefinition } from './sfz.js'
export { AudioSample, WavCodec, type BitDepth, type Encoding } from './wav.js'
export {
  MusicEngine,
  Song,
  Instrument,
  type StemOptions,
  type Diagnostic,
  type EngineOptions,
  type LoadOptions,
  type CreateOptions,
  type WavRenderOptions,
  type ValidationResult,
} from './engine.js'
export { AudioProcessor, type AudioOptions, type ProcessorOptions, type RenderOptions } from './renderer.js'
export { createEffect, type AudioEffect, type EffectSettings } from './effects.js'

export {
  WebAudioBackend,
  type AudioBackend,
  type PlaybackOptions,
  type AudioReport,
  type AudioConnection,
} from './backend.js'
export { Transport, type Key, type LoopRange, type TransportEvent } from './transport.js'
export { LivePlayer, type LiveData, type Command, type State as TransportState } from './live.js'
