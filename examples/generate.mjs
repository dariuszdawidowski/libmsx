import { MusicEngine } from 'libmsx'
import { writeFile } from 'node:fs/promises'

const [, , file, output, bars = '16', seed] = process.argv
if (!file || !output) throw Error('Usage: node examples/generate.mjs radio.msx take.mid [bars] [seed]')

const engine = new MusicEngine()
try {
  const song = await engine.load({ file, seed: seed === undefined ? undefined : Number(seed) })
  const take = song.generate({ bars: Number(bars) })
  // Keep the source MIDI and previous takes intact.
  await writeFile(output, take.encode(), { flag: 'wx' })
  console.log('Generated', bars, 'bars at', take.ppq, 'PPQ with seed', song.seed)
} finally {
  await engine.dispose()
}
