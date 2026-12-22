import { it, expect, describe } from 'vitest'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { MusicEngine, MidiFile, SfzDocument, AudioSample } from '../../src/index.js'
const root = 'examples/Off-Center/'

describe.skipIf(!existsSync(root + 'Off-Center-SFZ.mid'))('Off Center', () => {
  it('retains the original event timeline across all nine tracks', async () => {
    const midi = await MidiFile.load({ file: root + 'Off-Center-SFZ.mid' })
    expect(midi.ppq).toBe(32640)
    expect(midi.format).toBe(1)
    expect(midi.tracks.map((t) => t.notes.length)).toEqual([0, 152, 136, 304, 146, 452, 167, 32, 60])
    const ticks = midi.tracks.map((t) => t.events.map((e) => e.tick))
    expect(createHash('sha256').update(JSON.stringify(ticks)).digest('hex')).toBe(
      '3e5fdf36c11316c287216950c67366844ebcfa4352c0341c4802cc517a7bde94',
    )
    expect(MidiFile.parse(midi.encode()).tracks).toEqual(midi.tracks)
    const map = midi.map
    for (const tick of ticks.flat())
      expect(map.time({ ticks: tick }).frames).toBe(Math.round((tick * 689655 * 44100) / 32640 / 1e6))
  })

  it('maps percussion variants and decodes all original samples', async () => {
    const engine = new MusicEngine(),
      song = await engine.load({ file: root + 'off-center.msx' })
    expect(song.files).toHaveLength(88)
    expect([...song.instruments.values()].flatMap((i) => i.regions)).toHaveLength(89)
    const drums = (await SfzDocument.load({ file: root + 'Instruments/Drums-All.sfz' })).compile()
    for (const [id, keys] of Object.entries({
      kick: [36],
      snare: [38, 39, 40, 41, 43, 45],
      hihat: [42, 44, 46, 47, 48, 49, 50, 51],
    })) {
      const instrument = song.instruments.get(id)!
      expect(instrument.regions.map((r) => r.lokey)).toEqual(keys)
      for (const key of keys) {
        const region = instrument.keys[key][0]
        expect(region.sample).toBe(drums.keys[key][0].sample)
        expect(region.sample).toMatch('-' + (key === 43 ? 40 : key === 48 ? 44 : key) + '.wav')
        expect(region.velocityCurve[64]).toBeCloseTo(64 / 127)
      }
    }
    await song.preload()
    for (const file of song.files.filter((f) => !f.endsWith('09-Noise.wav'))) {
      const sample = await engine.samples.load({ file })
      expect([sample.sampleRate, sample.bitDepth, sample.channels.length]).toEqual([44100, 24, 1])
    }
    expect(engine.samples.stats().cachedSamples).toBe(88)
    expect((await AudioSample.load({ file: root + 'Reference.wav' })).channels).toHaveLength(2)
    await engine.dispose()
  }, 30000)

  it('replays a flattened radio take sample-for-sample with a different block size', async () => {
    const engine = new MusicEngine()
    try {
      const song = await engine.load({ file: 'examples/radio.msx', seed: 1994 })
      const sections = Array.from({ length: 6 }, (_, i) => song.phrase({ track: 'bass', bar: i * 4 + 1 }).id)
      expect(new Set(sections).size).toBe(6)
      const take = song.generate({ bars: 24 })
      for (const [index, track] of song.tracks.entries()) {
        const notes = take.tracks[index + 1].notes
        expect(notes.length).toBeGreaterThan(0)
        expect(notes.every((n) => song.instruments.get(track)!.keys[n.note].length > 0)).toBe(true)
      }
      const midi = MidiFile.parse(song.generate().encode())
      expect(midi.ppq).toBe(32640)
      expect(midi.tracks.map((t) => t.name)).toEqual([undefined, ...song.tracks])
      const data = structuredClone(song.document.data)
      delete data.pattern
      delete data.generator
      delete data.project.bars
      data.project.seed = song.seed
      const plain = await engine.create({ file: 'examples/take.msx', data, midi })
      const streamed = await song.renderToBuffer({ blockSize: 128 })
      const rendered = await plain.renderToBuffer({ blockSize: 511 })
      expect(streamed.frameCount).toBe(1946482)
      for (const [i, c] of streamed.channels.entries())
        expect(Buffer.from(c.buffer).equals(Buffer.from(rendered.channels[i].buffer))).toBe(true)
    } finally {
      await engine.dispose()
    }
  }, 60000)

  it('renders a complete mix independently of block boundaries', async () => {
    const engine = new MusicEngine()
    try {
      const song = await engine.load({ file: root + 'off-center.msx' })
      const mix = await song.renderToBuffer({ blockSize: 257 })
      expect(mix.frameCount).toBe(4954406)
      const other = await song.renderToBuffer({ blockSize: 1024 })
      for (const [index, channel] of mix.channels.entries()) {
        let peak = 0,
          energy = 0
        for (const x of channel) {
          peak = Math.max(peak, Math.abs(x))
          energy += x * x
        }
        expect(peak).toBeLessThan(1)
        expect(Math.sqrt(energy / channel.length)).toBeGreaterThan(0.01)
        expect(Buffer.from(channel.buffer).equals(Buffer.from(other.channels[index].buffer))).toBe(true)
      }
    } finally {
      await engine.dispose()
    }
  }, 60000)
})
