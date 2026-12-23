import { MusicEngine } from 'libmsx'

const [, , file, directory] = process.argv
if (!file || !directory) throw Error('Usage: node examples/production.mjs project.msx output-directory')

const engine = new MusicEngine()
try {
  const song = await engine.load({ file })
  const hats = song.sequence({ track: 'hihat' })
  const grid = { ticks: song.midi.ppq / 4 }
  const groove = hats.extractGroove({ grid, steps: 16 })
  console.log(
    'Mean offsets in ticks',
    groove.offsets.map((offset) => Math.round(offset * grid.ticks)),
  )
  // Edit only the in-memory arrangement. Never save over the reference project.
  hats.quantize({ grid, strength: 0.5 })
  hats.swing({ grid, ratio: 0.55 })
  const files = await song.renderStems({
    directory,
    groups: {
      drums: ['kick', 'snare', 'hihat'],
      music: ['bass', 'piano', 'vibes', 'reed', 'pad'],
      ...(song.tracks.includes('noise') ? { noise: ['noise'] } : {}),
    },
    end: { bar: 5 },
    bitDepth: 24,
  })
  console.log('Exported', files)
} finally {
  await engine.dispose()
}
