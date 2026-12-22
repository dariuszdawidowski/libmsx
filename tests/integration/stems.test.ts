import { expect, it } from 'vitest'
import { AudioSample, MemoryProvider, MusicEngine } from '../../src/index.js'

it('writes aligned tracks and groups with explicit shared DSP and safe paths', async () => {
  const provider = new MemoryProvider()
  const engine = new MusicEngine({ provider, sampleRate: 8000, panLaw: 0 })
  const pulse = new AudioSample([Float32Array.of(0.25, 0.125)], 8000)
  await pulse.save({ provider, file: 'a.wav', bitDepth: '32f' })
  const song = await engine.create({
    file: 'song.toml',
    data: {
      version: 1,
      project: {},
      track: {
        a: { audio: 'a.wav', bus: 'drums' },
        b: { audio: 'a.wav', start: { seconds: 0.001 } },
      },
      bus: { drums: { effect: [{ type: 'saturation', drive: 1 }] } },
      master: { gain: -6 },
    },
  })
  const read = async (file: string) => (await AudioSample.load({ provider, file })).channels[0]
  const files = await song.renderStems({ directory: 'out', bitDepth: '32f' })
  const [a, b] = await Promise.all(files.map(read))
  expect(a.length).toBe(10)
  expect(b.length).toBe(10)
  expect(a[0]).toBeCloseTo(0.25 * 10 ** (-6 / 20))
  expect(b[8]).toBe(a[0])
  expect(a[8]).toBe(0)
  expect(b[0]).toBe(0)
  await song.renderStems({ directory: 'out', groups: { all: ['a', 'b'] }, sharedEffects: true, bitDepth: '32f' })
  const wet = await read('out/all.wav')
  expect(wet).toEqual((await song.renderToBuffer()).channels[0])
  expect(wet[0]).not.toBe(a[0])
  await expect(song.renderStems({ directory: 'out', groups: { '../x': ['a'] } })).rejects.toThrow()
  await expect(song.renderStems({ directory: '.' })).rejects.toThrow(/overwrite/)
  await expect(song.renderStems({ directory: 'other', tracks: ['a', 'unknown'] })).rejects.toThrow()
  expect(await provider.exists('other/a.wav')).toBe(false)
  await engine.dispose()
})
