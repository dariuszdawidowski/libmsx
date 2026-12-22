# API and ownership

The root exports all data modules. Independent entry points are midi, sfz, wav,
samples, resources and project under libmsx/. Platform adapters are available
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
  track(id) returns a settings snapshot, instruments maps IDs to definitions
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
