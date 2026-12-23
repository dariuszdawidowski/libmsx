import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MemoryProvider, MusicEngine } from '../../src/index.js'

it('plays all three Night Line arrangements from the portable folder alone on a straight sixteenth grid', async () => {
  // Isolate the demo from the checkout, even when the optional reference bank is installed.
  const root = 'examples/night-line'
  const provider = new MemoryProvider()
  let bytes = 0
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    expect(entry.isFile()).toBe(true)
    const file = join(entry.parentPath, entry.name)
    const data = await readFile(file)
    bytes += data.length
    await provider.write(file.slice(root.length + 1).replaceAll('\\', '/'), data)
  }
  expect(bytes).toBeLessThanOrEqual(5_000_000)
  const engine = new MusicEngine({ provider })
  try {
    for (const file of ['night-line.msx', 'dub.msx', 'radio.msx']) {
      const song = await engine.load({ file, seed: 1994 })
      await song.preload()
      expect(song.files).toHaveLength(28)
      const midi = file === 'radio.msx' ? song.generate({ bars: 24 }) : song.midi!
      expect(midi.time({ bar: 33 }).seconds).toBe(80)
      for (const [i, id] of song.tracks.entries()) {
        const notes = midi.tracks[i + 1].notes
        expect(notes.length).toBeGreaterThan(0)
        expect(notes.every((n) => n.startTick % (midi.ppq / 4) === 0 && n.durationTicks % (midi.ppq / 4) === 0)).toBe(
          true,
        )
        expect(notes.every((n) => song.instruments.get(id)!.keys[n.note].length > 0)).toBe(true)
      }
      const audio = await song.renderToBuffer({ end: { bar: 2 } })
      for (const channel of audio.channels) {
        expect(channel.every(Number.isFinite)).toBe(true)
        expect(channel.some((x) => Math.abs(x) > 0.1)).toBe(true)
      }
      await song.dispose()
    }
  } finally {
    await engine.dispose()
  }
})
