# API and ownership

The root exports all data modules. Independent entry points are midi, sfz, wav,
samples, resources, effects and project under libmsx/. Platform adapters are available
from libmsx/node and libmsx/web. Vite builds ESM and tsc emits declarations.

## Project lifecycle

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
- `await song.saveAs({ file: 'mix.toml' })` writes a new TOML and adjacent MIDI,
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
  overrides project seed, then engine seed. Each instrument has its own sequence.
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
  Input quantization and batch stem export are planned for 0.4.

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
renderToBuffer to skip all inserts while retaining mixer settings and pan law.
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
history. All five built-ins use zero lookahead. processor.latencyFrames reports
the longest insert path in frames, currently zero. This excludes block delivery,
device latency, filter phase response and time spent computing the audio.

## Live playback

The default WebAudioBackend opens one shared context per engine on first use.
Browsers need a secure context (HTTPS or localhost), AudioWorklet and permission
to load the embedded worklet from a Blob URL under the host's content security
policy. For Node playback, install the optional peer `node-web-audio-api@^2.3.0`.
Offline rendering never opens the device. A custom AudioBackend passed to the
engine is closed by `engine.dispose()`.

```ts
import { MusicEngine } from 'libmsx'

const engine = new MusicEngine({ latency: 'interactive', polyphony: 128 })
const song = await engine.load({ file: '/music/off-center.toml' })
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
is dispatched as soon as the worklet processes the message, without quantization.
Actual touch-to-sound delay depends on the device, audio route and WebView.
