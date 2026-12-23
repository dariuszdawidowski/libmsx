# Verify a project

## Without a runtime

1. Parse UTF-8 TOML if a parser is available. Check the header, singular tables,
   field names, types and units. Resolve every ID and resource from its owner.
2. Check MIDI track indices including the conductor, channel filters, key and
   velocity coverage. Inspect release pairs, sustain, bends, CC order and PPQ.
3. For each generator, compute source tick intervals and exact conversion to
   the host PPQ. Trace the section matrix through a full round and its wrap.
   Check possible fills, intensity gates and independent layer combinations.
4. Identify missing files and unverified assumptions. Report static checks
   separately from libmsx validation. A text-only template is not a tested song.

## With libmsx available

For trusted files, run the following as an ESM script in a project resolving
libmsx. Pass the .msx file as the first argument. It does not write assets.
For untrusted input restrict resource access through the host provider first.

```js
import { MusicEngine } from 'libmsx'

const file = process.argv[2]
if (!file) throw Error('Expected a project path')
const engine = new MusicEngine()
try {
  const result = await engine.validate({ file })
  for (const warning of result.warnings) console.warn(warning)
  if (!result.valid) throw Error(JSON.stringify(result.errors))
  const song = await engine.load({ file, seed: 1994 })
  await song.preload()
  const layers = Object.keys(song.document.data.generator ?? {})
  if (layers.length) {
    for (const seed of [0, 1994, 2026]) {
      const take = song.generate({ bars: 32, seed })
      for (const id of layers) {
        const track = take.tracks.find((part) => part.name === id)
        if (!track) throw Error('Missing generated track ' + id)
        const bank = song.instruments.get(id)
        for (const hit of track.notes) {
          const regions = bank.keys[hit.note]
          if (!regions.some((r) => hit.velocity >= r.lovel && hit.velocity <= r.hivel)) {
            throw Error([id, seed, hit.startTick, hit.note, hit.velocity].join(' / '))
          }
        }
        console.log(id, seed, track.notes.length)
      }
    }
  }
  const audio = await song.renderToBuffer({ end: { seconds: 5 } })
  let peak = 0
  for (const channel of audio.channels) {
    for (const value of channel) peak = Math.max(peak, Math.abs(value))
  }
  if (!Number.isFinite(peak)) throw Error('Invalid PCM')
  console.log('Opening peak', peak)
} finally {
  await engine.dispose()
}
```

Adapt 32 bars to the actual section lengths, up to 1024 per take. Inspect
later positions with song.phrase({ track, bar }) if necessary. Test beyond
the preview and inspect every column explicitly. Sampling a few seeds cannot
prove every branch. For shuffle groups, load a fresh stopped song for each
one-based section and use song.adapt({ group, section, intensity: 1, bar: 1 })
before inspecting phrase IDs. Check lower intensities against intended rests.
A generated MIDI file omits WAV tracks, mixer state and effects.

For an intentional silent intro, measure a later known audible interval.
An audible master can hide missing tracks or contain only effect noise.
Check each required part, tail and transition separately. Region coverage
alone does not guarantee round-robin or random selection. Report the scope
of the checks and whether anyone listened to the result.
