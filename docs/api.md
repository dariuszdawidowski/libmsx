# API and ownership

The root exports all data modules. Independent entry points are generator, midi, sfz, wav,
samples, resources, effects and project under libmsx/. Platform adapters are available
from libmsx/node and libmsx/web. Vite builds ESM and tsc emits declarations.

## Version 1 public API (draft)

Import through the package names below. Internal dist files, generated chunks,
private fields and processor checkpoints are implementation details. The
project format retains version 1 independently of npm release numbers.
The package is ESM only. Use NodeNext resolution in Node projects or Bundler
resolution with Vite. Public declarations do not require browser globals.

| Import | Main exports |
| --- | --- |
| `libmsx` | MusicEngine, Song, Instrument, AudioProcessor, Transport, WebAudioBackend and data modules |
| `libmsx/midi` | MidiFile, MidiTrack, TempoMap |
| `libmsx/sfz` | SfzDocument and instrument types |
| `libmsx/wav` | AudioSample, WavCodec |
| `libmsx/samples` | SampleManager, AudioSample |
| `libmsx/project` | ProjectDocument, projectMimeType, mix |
| `libmsx/generator` | Generator, extractPattern, compileHarmony, pitches |
| `libmsx/effects` | createEffect, validateEffect |
| `libmsx/resources` | MemoryProvider, resources, read, write |
| `libmsx/node` | NodeProvider for filesystem access |
| `libmsx/web` | WebProvider for read-only URL access |

Use `import type` for EngineOptions, LoadOptions, CreateOptions, ValidationResult,
WavRenderOptions and Phrase. A Phrase has a one-based startBar, a length in
bars, a pattern id, a mode, an optional chord value and detached MIDI events.
Generator.perform uses local ticks. Song.phrase uses absolute ticks.
Construction via MusicEngine.load or MusicEngine.create is preferred for songs.
Both accept an optional unsigned 32-bit seed overriding the project for this
session without modifying the saved seed. Asynchronous creation errors reject
the returned promise, including a missing destination for supplied MIDI.

## Project lifecycle

Use `.msx` for new projects. Legacy `.toml` projects still load. Saving in
place updates the header and retains the original path. Use saveAs with
a new basename to migrate a project without overwriting an existing MIDI file.

- `new MusicEngine({ provider })` accepts an optional ResourceProvider. Defaults
  are filesystem in Node and read-only fetch in a browser. Web servers must
  support asset URLs and CORS as applicable. Resource checks use HEAD, falling
  back to GET on 405/501. MemoryProvider supports in-memory files and tests.
- `await engine.validate({ file })` returns valid, errors and warnings. Loading
  parses TOML, MIDI and SFZ, checks references and WAV existence. Decode WAV
  payloads with `await song.preload()` to detect corrupt audio. These checks do
  not certify the validity of arbitrary untrusted binary inputs.
- `await engine.load({ file })` returns a Song. Its tracks property lists IDs,
  track(id) exposes editable mix settings, instruments maps IDs to definitions
  and files lists unique WAV paths. Inspect document.data for project metadata.
  Reopen after changing resource bindings to rebuild references.
- `await engine.create({ file, data, midi })` accepts ProjectData and an optional
  MidiFile. Supply project.midi as its destination. Other resources must exist.
  Creation does not write until save. Use fresh paths for new projects.
- `await song.save()` writes the current TOML and changed MIDI, potentially
  overwriting the referenced MIDI. It never writes SFZ or WAV. Use saveAs
  before editing shared MIDI. Multi-file saves are not transactional.
- `await song.saveAs({ file: 'mix.msx' })` requires a `.msx` destination and writes an adjacent MIDI file when present. It
  rejects existing destinations and switches the active project. The parent
  directory must exist. Shared WAV and SFZ references are rebased.
- `song.document.save({ file })` exports TOML only with the original path strings.
  Pass the provider explicitly for standalone exports on custom storage.
  `song.midi?.save({ file })` exports MIDI without changing project ownership.
- `await song.dispose()` releases sample references. `engine.samples.releaseUnused()`
  evicts unreferenced decoded PCM. `await engine.dispose()` closes songs and clears
  the cache. Application references may still retain data.

## Data modules

- MidiFile.load, SfzDocument.load, ProjectDocument.load and AudioSample.load
  accept `{ file, provider? }`. MIDI uses parse(bytes) and encode(). Text
  documents use parse({ text }) and stringify(). WavCodec uses decode(bytes)
  and encode({ sample, bitDepth }). These pure operations need no filesystem.
- SampleManager.load({ file }) is lazy and deduplicates concurrent requests.
  preload({ files }) loads a batch. retain/release with { file } pin and unpin
  an entry. reload({ file }) replaces cached data for subsequent loads.
  stats() counts cached, loading and referenced samples and decoded PCM bytes.
  Treat shared Float32Array data as read-only.
- AudioSample editing returns new buffers. Use trim({ start: { frames: 0 },
  end: { frames: 100 } }) with exclusive end, normalize({ peak: -1 }) in dBFS,
  reverse(), fadeIn/fadeOut with frames or milliseconds and resample({ sampleRate }).
  Save with `await sample.save({ file, bitDepth: 24 })`.

## Offline rendering

```ts
song.track('snare').gain = -3
song.bus('drums').pan = -0.1
song.master.gain = -2
const pcm = await song.renderToBuffer({
    tracks: ['kick', 'snare'],
    start: { bar: 5 },
    end: { bar: 9 },
    sampleRate: 48000,
    blockSize: 256,
    seed: 42
})
const bytes = WavCodec.encode({ sample: pcm, bitDepth: 24 })
```

- MusicEngine and individual renders accept sampleRate (1..384000 Hz, default
  44100), blockSize (1..65536 frames, default 256), polyphony (1..4096 voices,
  default 128) and seed (unsigned 32-bit, default 0). An explicit render seed
  overrides the session seed. Generated projects choose their seed as described below. Each instrument has its own sequence.
- Each render prepares a fresh processor and automatically preloads resources.
  Output is a stereo AudioSample. Use song.render({ file, bitDepth, ...options })
  to write WAV with a writable provider. The default bit depth is 24. An existing
  destination is overwritten. Float PCM can exceed ±1. Integer exports clip.
- The range is [start, end). By default it runs from zero to the later of the
  last MIDI event and the end of the last audio clip, including muted tracks.
  Set tailSeconds (nonnegative, default 0) to extend this interval for releases
  and one-shots. The extension also processes subsequent events if present.
  Explicit physical positions resolve directly to audio frames. A range render
  processes the prefix from zero to reconstruct voices, controllers and variations.
- Tracks accepts an array of track IDs. The selection intersects the current
  mute and solo settings. Soloing a bus includes its descendants. Muted paths
  do not compete for voices. Strip pan acts as stereo balance after mono source
  panning. Mono clips start centered.
- Set `new MusicEngine({ panLaw: -3 })`, `song.master.panLaw = 0` or
  `song.renderToBuffer({ panLaw: -4.5 })`. Render or processor options override
  the project, which overrides the engine. A new processor picks up changes.
  The default −3 setting preserves the original equal-power curve (−3.01 dB
  at center). Zero keeps the near channel at unity and fades the far channel
  linearly. The −4.5 and −6 curves use a power function with the specified
  center attenuation. All laws preserve unity at the selected extreme.
  This applies once to mono SFZ voices and mono WAV clips. Stereo sources,
  track balance, buses and the master output receive no extra attenuation.
- MIDI Note On/Off, CC64 sustain, CC120 all sound off, CC123 all notes off and
  pitch bend (±2 semitones) affect sound. Other MIDI events are retained but
  do not control the sampler. Voices are stolen from the quietest releasing
  envelope first, then the quietest held envelope, oldest first on ties.
  Stealing and choke cuts are immediate. Very abrupt cuts may click.
- The full mix and WAV encoding are in memory. Rendering uses synchronous CPU
  work after loading. The playground runs it in a worker to keep the UI responsive.

## PCM blocks

```ts
const processor = await song.processor({ blockSize: 128 })
const left = new Float32Array(processor.blockSize)
const right = new Float32Array(processor.blockSize)
while (processor.position < processor.durationFrames) {
    const frames = Math.min(processor.blockSize, processor.durationFrames - processor.position)
    processor.process(left, right, frames)
    // Consume the first frames samples of each channel before the next call.
}
```

The processor snapshots the schedule and mixer at creation. Use a new processor
after edits. Its buffers must be distinct and large enough for 1..blockSize frames.
Each call replaces the requested prefix and advances position. Processing beyond
durationFrames is allowed for tails. meter(id) exposes linear peakLeft, peakRight,
rmsLeft and rmsRight for the most recent block, defaulting to master. The returned
meter object is reused. stolenVoices counts pool replacements. Drop the processor
when done to release its own references to decoded samples.

## DSP and bypass

```ts
song.bus('drums').effect = [{ type: 'compressor', threshold: -16, ratio: 2 }]
song.master.effect = [
    { type: 'saturation', drive: 0.15, bypass: true },
    { type: 'softClipper', gain: 2, ceiling: -1 }
]
const dry = await song.renderToBuffer({ effects: false })
const wet = await song.renderToBuffer()
```

Inserts run in declaration order on the summed stereo input of each strip,
before its gain and balance. An empty or omitted chain leaves the signal unchanged.
The processor builds fresh state for each enabled insert. A bypassed insert is
omitted at preparation time. Pass effects: false to processor, render or
renderToBuffer to skip all inserts and auxiliary sends while retaining main routing, automation and pan law.
Change settings before creating the next processor. For file syntax and defaults
see [insert effects](formats.md#insert-effects).

```ts
import { createEffect } from 'libmsx/effects'

const eq = createEffect({
    sampleRate: 48000,
    effect: { type: 'equalizer', frequency: 120, gain: 2, q: 0.7 }
})
const left = new Float32Array(128)
const right = new Float32Array(128)
eq.process(left, right, 128)
eq.reset()
```

AudioEffect exposes latencyFrames, process(left, right, frames) and reset().
Processing modifies the specified prefix in place. Reset clears filter and detector
history, delay lines and generator state. All built-ins use zero lookahead. processor.latencyFrames reports
the longest insert path in frames, currently zero. This excludes block delivery,
device latency, filter phase response, intentional wet delays, tape modulation
and time spent computing audio. Use tailSeconds for offline echo and reverb
tails. Live playback ends at the arrangement boundary and clears effect history
on seek and loop wraps.

## Parallel routing and automation

```ts
song.document.data.bus ??= {}
song.document.data.bus.room = { effect: [{ type: 'reverb', decay: 1.4, mix: 1 }] }
song.track('snare').send = [{ bus: 'room', gain: -12 }]
song.track('bass').effect = [
  { type: 'compressor', sidechain: 'kick', threshold: -22, ratio: 4, attack: 1 },
]
song.track('piano').automation = {
  pan: [{ seconds: 0, value: -0.5 }, { seconds: 4, value: 0.5 }],
}
await song.render({ file: 'parallel.wav', tailSeconds: 2 })
```

Configure the routing and lanes before live preparation. Changes to base
faders apply until the first automation point. Playground sliders for automated
parameters display the curve at the audible position and are read-only.
Soloing a return keeps its upstream sends and suppresses unrelated dry paths.
Muting a track also silences its sends. An excluded or muted sidechain source
provides silence. Include detector tracks in the same group when their interaction
is important. For standalone compression, pass `detector: { left, right }` to
createEffect with reusable Float32Array buffers. Fill them before each call.
See [routing](formats.md#sends-and-sidechains) and [automation](formats.md#automation).

## Live playback

The default WebAudioBackend opens one shared context per engine on first use.
An optional `destination(context)` callback can return a host audio node from
that context. The host connects it to the desired output and manages its lifetime.
The default is the context destination. Narrow the unknown context to the
platform audio type before using its methods.
Browsers need a secure context (HTTPS or localhost), AudioWorklet and permission
to load the embedded worklet from a Blob URL under the host's content security
policy. For Node playback, install the optional peer `node-web-audio-api@^2.3.0`.
Offline rendering never opens the device. A custom AudioBackend passed to the
engine is closed by `engine.dispose()`.

```ts
import { MusicEngine } from 'libmsx'

const engine = new MusicEngine({ latency: 'interactive', polyphony: 128 })
const song = await engine.load({ file: '/music/night-line.msx' })
const unsubscribe = song.transport.on((event) => {
  if (event === 'error') console.error(song.transport.error)
})

playButton.onclick = async () => {
  await song.play()
}

pad.onpointerdown = (event) => {
  if (!song.transport.ready) return
  song.trigger({ track: 'kick', note: 36, velocity: 110 })
  const hit = song.time({ timestamp: event.timeStamp })
  console.log(hit.seconds, hit.ticks)
}
```

Call `song.prepare()` or `song.play()` directly in a user gesture and await it
before enabling pads. Preparation decodes samples and copies the session into
the worklet. Each prepared session needs additional memory for its PCM.
Preload with `song.preload()` to reduce first-play delay. The device controls
the output quantum. The latency hint defaults to interactive and also accepts
balanced or playback. The host can override it.

- `await song.play({ start: { ticks: 960 } })` starts at an explicit position.
  A plain play resumes a pause or starts at the pending seek, loop start or zero.
  The promise resolves on startup. Subscribe to `ended` for completion.
- `song.pause()` freezes the sequencer. `song.resume()` continues it.
  `song.stop()` clears voices and returns to zero while retaining loop settings.
- `song.seek({ seconds: 12.5 })` reconstructs scheduled voices, sample offsets,
  MIDI controllers and variant selection. Skips and loop wraps reset DSP
  history and cut live notes. Use offline rendering for a continuous effect history.
- `song.loop()` repeats the entire timeline. For a half-open range use
  `song.loop({ start: { bar: 2 }, end: { bar: 6 } })`. Bars start at one.
  `song.unloop()` disables repetition. Transport equivalents are
  `setLoop(range)` and `clearLoop()`. Wraps can occur inside an output block.
- After preparation, read `song.transport.position`, `audible` and `duration`
  in frames, seconds or milliseconds. MIDI adds ticks, BPM, bar and beat.
  The duration excludes tails. The loop getter uses device frames.
  Events include play, pause, resume, stop, seek, loop, unloop, wrap, ended
  and error. Call the returned unsubscribe function when removing the UI.
- Set `song.track('kick').mute`, `song.bus('drums').gain` or `song.master.pan`
  directly. Gain (dB), pan, mute and solo updates reach the running mixer.
  Reload after structural edits. The playground's offline worker independently
  opens the saved project, so its previews omit unsaved live changes.
- Use `song.noteOn({ track: 'piano', note: 60 })` and matching `noteOff` for held
  notes. For an independent bank, call `const drums = await engine.instrument({ file: 'drums.sfz' })`
  from a gesture, then `drums.trigger({ note: 36 })` or use noteOn and noteOff.
  Release the bank with `await drums.dispose()`. Dispose the song to disconnect
  its worklet and the engine to close all sessions and the device.

### Timing taps

The render head leads the speakers. Use `transport.audible` for a visual cursor
and pass a recent performance-origin event timestamp in milliseconds to
`song.time({ timestamp })` for scoring. Output timestamps are preferred.
When unavailable the backend estimates audible time from the context clock
and reported latency. `song.transport.stats()` exposes latency estimates in
seconds, the last block size in frames and calibration in milliseconds.
A positive `song.transport.calibrate({ milliseconds: 15 })` moves the scored
tap 15 ms earlier. It leaves monitoring and source MIDI unchanged. Live input
is immediate by default. See [pad quantization](#pad-quantization) for opt-in timing.
Actual touch-to-sound delay depends on the device, audio route and WebView.

## MIDI editing

```ts
const hats = song.sequence({ track: 'hihat' })
const ppq = song.midi!.ppq
const grid = { ticks: Math.round(ppq / 4) }
const range = { start: { ticks: 0 }, end: { ticks: 4 * ppq } }
const groove = hats.extractGroove({ grid, steps: 16 })
hats.quantize({ grid, strength: 0.5, range })
hats.swing({ grid, ratio: 0.55, range })
hats.humanize({ ticks: 3, velocity: 4, seed: 42, range })
song.sequence({ track: 'snare' }).applyGroove({ grid, groove, strength: 0.7 })
```

These methods also work on any MidiTrack from `libmsx/midi`. The sequence
is the underlying SMF track. Project tracks bound to the same MIDI index
share edits, including Type 0 arrangements. Use a channel filter if needed.
The notes getter returns detached values. Edit before live preparation, which
takes a snapshot. Later changes are available to new offline renders and MIDI
exports. Reopen the saved project to hear those changes in a new live session.

- Range matches note starts in [start, end), optionally filtered by note
  (0–127) and channel (0–15). Times and durations are integer ticks.
  Omit range for all matched notes. Mutations below return the match count.
- `track.update({ range, velocity: 100, duration: { ticks: 240 } })` replaces
  supplied fields only. Other fields are note, channel, start and releaseVelocity.
  Velocity is 1–127, release velocity 0–127 and new durations are positive.
  `track.remove({ range })` deletes both events. Use an explicit empty range
  to remove all matched notes. Unpaired events and controllers remain.
- `track.transpose({ semitones: -12, range })` and `track.shift({ ticks: 3, range })`
  accept signed integers. Negative resulting times, invalid pitches and edits
  that would exchange FIFO releases reject the batch before changing events.
  The original end marker can extend but does not shrink automatically.
- Grids are positive integer tick intervals anchored at zero. At 32640 PPQ a
  sixteenth is 8160 ticks. Quantize moves starts toward the nearest line,
  rounding ties forward. Strength ranges from 0 to 1 (default 1). Swing adds
  a delay to odd slots. Ratio is the first subdivision's share of a pair,
  from 0.5 (straight) to 0.75. Repeated swing adds more delay.
- Humanize adds independent uniform integer offsets within ±ticks and ±velocity.
  Both default to zero. Seed is unsigned 32-bit, default zero. Time is clamped
  at zero and velocity to 1–127. All timing transforms preserve note lengths.
- A groove stores the mean timing offset per repeating slot as a fraction of
  the grid interval. Use 1–65536 steps. Empty slots have zero offset. Applying
  a groove blends toward its target grid with strength 0–1 (default 1).
  Use the destination PPQ to choose the target grid. Dynamics are unchanged.

## Pad quantization

```ts
await song.play()
song.trigger({ track: 'kick', note: 36, quantize: { ticks: 8160 } })
song.trigger({ track: 'snare', note: 38, quantize: false })
```

The worklet schedules each quantized one-shot at the first grid frame at or
after receipt during playback. It follows tempo changes and can split a block.
This adds up to one grid interval of musical delay. A hit crossing the loop
end sounds on wrap. With no remaining line before song end it plays immediately.
Pause freezes pending hits. Stop, seek, restart or changing the loop clears them.
Pads outside playback, held keys and standalone instruments remain immediate.
The playground grid affects future taps only. Scoring uses the original input
timestamp. Pad monitoring does not record notes or modify imported MIDI.

## Stem export

```ts
const files = await song.renderStems({
  directory: './stems',
  groups: { drums: ['kick', 'snare', 'hihat'], bass: ['bass'] },
  sampleRate: 44100,
  bitDepth: 24,
})
```

Omit groups for one WAV per project track or pass tracks to select a subset.
Names start with an ASCII letter followed by letters, digits, underscores or
hyphens. Names must be unique ignoring case. Every stem uses the same range,
timeline length, sample rate and tail. Mute, solo, routing, gain, pan and track
inserts remain active. Auxiliary sends and bus and master inserts default to bypass. Set sharedEffects
to true to process each isolated stem through those inserts separately or
effects to false to bypass all inserts. Nonlinear processing and independent
voice limits mean summed stems can differ from a full mix.

The method returns resolved file paths in export order. Node creates missing
directories. Use a writable provider. Files are rendered sequentially and
existing destinations are overwritten. A failed batch may leave earlier
files on disk. Use a dedicated output directory and keep the project unchanged
until the promise settles. No project references are rewritten.

## Pattern sequencing

```ts
import { MusicEngine } from 'libmsx'

const engine = new MusicEngine()
const song = await engine.load({ file: 'examples/night-line/radio.msx', seed: 1994 })
console.log(song.seed, song.phrase({ track: 'kick', bar: 8 }))
await song.generate({ bars: 32 }).save({ file: 'take.mid' })
await song.render({ file: 'take.wav', end: { bar: 33 } })
await engine.dispose()
```

Use a new destination for each take. MIDI export materializes a detached
Type 1 file with tempo and meter on the conductor and one track per project
instrument in project order. It retains the project PPQ. It excludes WAV
clips, mixer state and effects. The source SMF and project bindings stay intact.
Generate accepts 1–1024 bars and an optional seed override. A partial final
phrase is cut at the requested boundary. Use song.midi to access the original
clock file. Pattern contents are captured on load. Reopen after editing a source.

Use `await song.play()` as usual. The presence of a generator enables continuous
playback. There is no separate mode switch. Each layer keeps one play cursor
and reuses its prepared bank without accumulating the event history. Ordinary
phrase boundaries preserve DSP and sampler state. Explicit transport loops
replay the same choices and reset DSP as for finite songs. Stop ends playback.
A long seek reconstructs controller and voice state from the beginning and can
take longer on the control thread. After preparation, transport.endless signals
that transport.duration is the finite preview, not a playback limit. Offline
rendering and stems use that preview unless an explicit end is supplied.
Tail seconds extend processing, including subsequent generated notes.

For generated projects, seed precedence is play (before preparation), load,
project, engine, then a fresh unsigned 32-bit session seed. Read song.seed
to reproduce a take. The random seed is not saved automatically. Set
project.seed to persist a choice. Phrase choices use independent track seeds unless a shared shuffle group is configured.
Sampling variations remain independent per track. A fixed seed and identical inputs reproduce the same
take across live playback, offline processing and exports. Asking for a
phrase never advances any cursor. The result includes its ID, one-based
startBar, bars and detached channel events in absolute project ticks.

The standalone selector is independent of audio devices, projects and assets.

```ts
import { Generator } from 'libmsx/generator'

const layer = new Generator({
  track: 'kick',
  seed: 1994,
  bank: { main: { bars: 2 }, alt: { bars: 2 } },
  sequence: { patterns: ['main', 'alt'], weights: [4, 1], changeEvery: 4 },
})
console.log(layer.pick({ bar: 9 }))
```

Use extractPattern({ midi, pattern, ppq }) to prepare a relative clip from a
MidiFile. See [pattern definitions](formats.md#midi-patterns-and-sequences)
for units, note boundaries and meter limitations. The host chooses compatible
musical material. This version does not infer chords or transpose phrases.

### Comparing performances

```ts
const song = await engine.load({ file: 'examples/night-line/radio.msx', seed: 1994 })
const phrase = song.phrase({ track: 'vibes', bar: 5 })
console.log(phrase.id, phrase.mode, phrase.events)
const varied = song.generate({ bars: 16 })
song.variations = false
const original = song.generate({ bars: 16 })
await song.dispose()
```

Song.phrase returns the covering phrase with absolute event ticks. For a
standalone Generator, use `layer.perform({ bar, bank, ppq })` with clips from
extractPattern and their common PPQ. It returns id, startBar, bars, mode and
detached events relative to the phrase start. Bars are one-based. Selection
and note decisions depend on the seed and absolute phrase position, so seeking
does not consume random draws.

Song.variations defaults to true. Set it before preparing playback or creating
a processor. Existing audio sessions keep their prepared settings. New renders,
phrase inspection and generated MIDI use the current setting. Disabling it
preserves shuffle, fills and rests. Saving the project preserves the authored
[variation settings](formats.md#phrase-cycles-and-note-variations).

### Harmony queries

```ts
import { pitches, extractPattern } from 'libmsx/generator'

const harmony = { chords: ['Cm9', 'Fm7', 'Abmaj7', 'G7b9'] }
const notes = pitches({ harmony, bar: 2, low: 60, high: 71 }) // [60, 63, 65, 68]
const clip = extractPattern({ midi, pattern: { track: 1, bars: 4 }, harmony })
```

Use pitches to populate a keyboard or check a candidate MIDI note. Bar is
one-based and wraps through the progression. The inclusive MIDI range defaults
to 0–127. compileHarmony(harmony) returns a transferable plan with one 12-bit
mask per bar (bit 0 is C) and an optional copy of the chord symbols.
Project loading resolves [named guides](formats.md#harmony) automatically.
For standalone extraction supply the resolved definition as harmony.
Generator.perform and Song.phrase expose the chord at the requested bar as
`chord`, undefined for scale-only or unguided patterns. The chord describes
the guide even during a rest or when variations are disabled.

### Adaptive playback

```ts
const song = await engine.load({ file: 'examples/night-line/radio.msx', seed: 1994 })
song.adapt({ group: 'band', section: 4, intensity: 0.3, bar: 1 })
song.adapt({ group: 'band', section: 4, intensity: 1, bar: 5 })
song.adapt({ group: 'band', section: 'auto', bar: 9 })
await song.play()
```

Each call sets the complete state of a shuffle group. Section is a one-based
index into each member's patterns list. The default 'auto' resumes the seeded
order at the current absolute position. Intensity defaults to 1 and controls
[layer entry thresholds](formats.md#adaptive-layers). Each cue holds until the
next cue for its group. A new cue replaces any at the same group and bar.

Omit bar for bar 1 while stopped or the next phrase boundary with 100 ms of
scheduling headroom during playback or pause. The returned Cue includes the
chosen bar. Explicit bars must be aligned and at least that far ahead.
Transport.nextPhrase({ bars: 4 }) exposes this calculation. Await preparation
or play before sending live changes. Clear an active loop with song.unloop()
before editing cues. Loops created afterwards replay the scheduled timeline.

Stop and seek preserve cues. To reset, stop, disable looping and call
song.clearCues(). Cues stay in memory for the session and are excluded from
.msx saves. Use song.generate() to flatten the arrangement to MIDI. New
renders use the same cues. Existing offline processors keep their snapshots.
Schedule musical changes at phrase rate. Each update sends the full timeline
to support random access and backward seeks.

Standalone Generator.schedule({ cues }) replaces the timeline. Supply full
Cue objects sorted by bar with one entry per group per boundary. Generator.pick
returns the underlying pattern even when gated. Generator.active({ bar })
reports the intensity gate. Generator.perform also applies cycle rests.
