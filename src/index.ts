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
  type Cue,
} from './generator.js'
export * from './midi.js'
export * from './project.js'
export * from './resources.js'
export * from './samples.js'
export * from './sfz.js'
export * from './wav.js'
export { MusicEngine, Song, Instrument, type StemOptions, type Diagnostic } from './engine.js'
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
