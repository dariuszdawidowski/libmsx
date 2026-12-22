# libmsx

A TypeScript music library for Node.js 22.12+ and modern browsers using ESM.
Version 0.1.0 reads and writes music projects, MIDI, SFZ and WAV. It prepares
instruments and PCM samples in memory. Playback and mix rendering are future work.

## Quick start

From a checkout, run `npm ci` and `npm run build`. Use `npm run dev` for the
Vite project inspector. It accepts a project URL. The optional local Off Center
session is excluded from Git and npm.

```ts
import { MusicEngine } from 'libmsx'

const engine = new MusicEngine()
try {
    const song = await engine.load({ file: './examples/Off-Center/off-center.toml' })
    console.log(song.title, song.midi?.ppq, song.tracks)
    await song.preload()
    console.log(engine.samples.stats())
} finally {
    await engine.dispose()
}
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

- `npm run typecheck` checks the library, tests and playground.
- `npm test` runs unit, integration and regression tests. The local Off Center
  suite skips when its MIDI file is absent.
- `npm run test:browser` builds the package and runs a headless smoke test using
  locally installed Google Chrome and Playwright Core.
- `npm pack` builds the ESM entries and declarations and creates a local archive.

MIT. See LICENSE. Source recordings and instrument banks are not distributed.
