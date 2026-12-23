# libmsx

A TypeScript music library for Node.js 22.12+ and modern browsers using ESM.

**1.0.0 is in development and has not been released.** The API may still change.

libmsx arranges MIDI patterns continuously, edits and sequences MIDI, plays SFZ voices into stereo PCM, mixes audio
tracks and buses, applies [insert effects](docs/formats.md#insert-effects) and supports live playback and offline WAV export. Offline work requires no audio device.

Project files use the [`.msx` extension](docs/formats.md#toml-project-format-v1) and contain UTF-8 TOML.

## First beat

Install the local development archive from its directory in a Node.js project.

```sh
npm install ./libmsx-1.0.0.tgz
node node_modules/libmsx/examples/first-beat.mjs
```

The [example](examples/first-beat.mjs) creates a fresh directory, prints its
name and writes a four-bar groove at 87 BPM. Open `beat.wav` to listen.
Edit `beat.mid` or `kit.sfz` and load `beat.msx` to render another take.
All three drum samples are synthesized locally. No device, optional peer or
external assets are required. From the repository, run `npm pack` to build
the archive or `npm run build` and `node examples/first-beat.mjs` to skip installation.

```js
import { MusicEngine } from 'libmsx'

const engine = new MusicEngine()
try {
  const song = await engine.load({ file: process.argv[2] })
  song.track('drums').gain = -3
  await song.render({ file: 'remix.wav', end: { bar: 5 }, bitDepth: 24 })
} finally {
  await engine.dispose()
}
```

Save this as `remix.mjs` and pass the generated project path as the first argument.
The render overwrites `remix.wav` in the working directory. Browser hosts can
use `renderToBuffer()` with the same timing options.

## Repository playground

From a checkout, run `npm ci` and `npm run build`. Use `npm run dev` for the
Vite project inspector. Enter a project URL, choose **Inspect**, then **Play** for live playback. The default [Night Line](examples/night-line/README.md) session is an 80-second,
96 BPM instrumental with eight tracks, a straight sixteenth-note grid and four
live drum pads. Copy the entire `examples/night-line` folder to use it elsewhere.
The three monitor presets share one bank of 28 WAV files under 5 MB on disk.
The inspector reports decoded Float32 memory separately.

If Play advances silently, check the signal next to **Use media output**.
A changing dBFS value shows signal before the browser routes it to the device.
**Use media output** sends the live mix through a media element without rendering
a WAV. This path can add latency. Select **Use direct output** for low-latency
pad monitoring. The displayed device latency excludes media buffering.

Choose **Dub mix → Inspect → Play**
to hear kick-triggered bass compression, filtered snare echoes and an automated
piano pan. Solo the echo or room bus to hear just that return. The project is
`examples/night-line/dub.msx` and leaves the original mix untouched.

Choose **Endless radio → Inspect → Play** to try [pattern sequencing](docs/api.md#pattern-sequencing).
The radio example (`examples/night-line/radio.msx`) uses the middle 24 bars of Night Line. Six four-bar sections
play in shuffled order. Bass, chords, leads and drum breaks change together
with independent note choices on the straight grid. Leave Seed blank for a fresh take on each inspection. The session displays the current phrases and keeps playing
past the 16-bar export preview. Stop and Play repeat the same take.

To compare performances, enter **1994** in **Seed**, then **Inspect → Play**.
The current chord appears next to the phrase names. The first four bars
follow Bbmaj9, Am7, Gm9 and C9. The [harmony guide](docs/formats.md#harmony)
controls the new pitches available to the bass and lead instruments.
Listen for hi-hat accents and changes in the reed line. Uncheck
**Note variations**, then repeat **Inspect → Play**. The section order and
planned rests stay the same. A tilde marks a layer in variation mode.
See [variation controls](docs/formats.md#phrase-cycles-and-note-variations).

Try [adaptive playback](docs/api.md#adaptive-playback) while the radio plays.
Select **Brass**, set **Intensity** to 30% and press **Queue change**.
The display shows the target bar. At the next four-bar boundary the rhythm
section takes over. Queue Brass again at 100% to bring in the keys and reed.
Queue **Auto** at 100% to resume the seeded arrangement. Inspect resets all cues.
The offline preview still covers only the first 16 bars.

Pad grid defaults to Off. Select 1/8, 1/16 or 1/32 to hear hits on upcoming subdivisions.
Choose **Render WAV**
to listen to or download the finished mix. Choose **Render without effects**
for a dry comparison. After both renders, switch between the two cached
files at the current position. The player pauses when switching. The optional local Off Center
session is excluded from Git and npm. Only the legacy projects at `examples/dub.msx` and `examples/radio.msx` and their optional regression tests still use it.

```ts
import { MusicEngine } from 'libmsx'

const engine = new MusicEngine()
try {
  const song = await engine.load({ file: './examples/night-line/night-line.msx' })
  console.log(song.title, song.midi?.ppq, song.tracks)
  await song.render({ file: 'mix.wav', sampleRate: 44100, bitDepth: 24 })
  console.log(engine.samples.stats())
} finally {
  await engine.dispose()
}
```

The example uses a writable Node provider. For the browser, use
`song.renderToBuffer()` and `WavCodec.encode({ sample })`. See [live playback](docs/api.md#live-playback) and [offline rendering](docs/api.md#offline-rendering).

For live Node output, install the optional peer with `npm install node-web-audio-api`
and run `node examples/play.mjs examples/night-line/night-line.msx` after building.
Press Ctrl+C to stop.

To render from the repository after building:

```sh
node examples/render.mjs examples/night-line/night-line.msx mix.wav
```

To try [MIDI editing](docs/api.md#midi-editing) and [stem export](docs/api.md#stem-export),
run this example after building. It edits a copy in memory and writes two
aligned WAVs covering four bars. Use an empty output directory.

```sh
node examples/production.mjs examples/night-line/night-line.msx ./stems
```

To export a reproducible 32-bar MIDI arrangement with seed 1994, run

```sh
node examples/generate.mjs examples/night-line/radio.msx take.mid 32 1994
```

Create MIDI without any external resources:

```ts
import { MidiFile } from 'libmsx/midi'

const midi = new MidiFile({ format: 0, ppq: 32640, bpm: 87 })
midi.tracks[0].add({
  note: 36, velocity: 112, start: { ticks: 3 }, duration: { ticks: 1200 }
})
console.log(midi.time({ ticks: 3 }))
const bytes = midi.encode()
```

See the [API guide](docs/api.md), [project format](docs/formats.md#toml-project-format-v1),
[format notes](docs/formats.md) and [roadmap](ROADMAP.md).

## Verification

- `npm run check` checks types, runs Vitest, verifies the packed library and exercises Node audio.
- `npm run test:package` installs the archive in an isolated consumer, checks the public exports and TypeScript declarations, rebundles with Vite and renders the example.
- `npm run typecheck` checks the library, tests and playground.
- `npm test` runs unit, integration and regression tests. The local Off Center
  suite skips when its MIDI file is absent.
- `npm run test:browser` builds the package and runs a headless smoke test using
  locally installed Google Chrome and Playwright Core.
- `npm run test:node-audio` runs the Node worklet with a silent output.
- `npm pack` builds the ESM entries and declarations and creates a local archive.

MIT. See LICENSE. Source recordings and instrument banks are not distributed.

## DSP benchmark

Choose **Check DSP speed** after inspection to measure the current mix in a
browser worker, including on a phone. For comparable runs stop live playback,
keep the page in front and use the same project, seed and cues. The test
processes up to 12.8 seconds at 48 kHz with 128-frame blocks, excluding up to
20 warm-up batches from the result. It reports average speed relative to real
time and the 95th percentile of elapsed time per 16-block batch as a fraction
of its 42.67 ms budget. Lower percentages leave more headroom. Batching reduces
timer noise but can hide individual missed deadlines. Check playback on real
devices too. This test cannot measure output latency or AudioWorklet dropouts.


Run `npm run benchmark` with Night Line, or
`npm run benchmark -- path/to/project.msx` with your own project.
The benchmark removes project inserts in memory and compares the same section
with a fixed five-effect master chain on and off. It measures three passes per
mode at 48 kHz and 128 frames per call, warming up for up to 20 seconds of
audio and timing the following 20 seconds or the remaining duration.
The mean and p99 wall times are milliseconds per block. The mean budget
percentage compares wall time with the 2.667 ms audio deadline. Process CPU
is CPU time divided by the equivalent audio duration, expressed as a percentage
of one core. Loading, processor preparation, WAV encoding and device I/O are
excluded. These offline measurements cannot predict phone touch latency.
