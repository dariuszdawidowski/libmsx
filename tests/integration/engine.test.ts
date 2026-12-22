import { it, expect, vi } from 'vitest'
import { MemoryProvider, SampleManager, AudioSample, MusicEngine, MidiFile, ProjectDocument } from '../../src/index.js'

it('saves project copies, resolves shared assets, holds resources and disposes', async () => {
  const provider = new MemoryProvider(),
    engine = new MusicEngine({ provider })
  await new AudioSample([Float32Array.of(0, 0.5)], 44100).save({
    file: 's.wav',
    provider,
  })
  await provider.write('bank/kit.sfz', new TextEncoder().encode('<region> key=36 sample=../s.wav'))
  const midi = new MidiFile({ bpm: 87 })
  const song = await engine.create({
    file: 'music/test.msx',
    midi,
    data: {
      version: 1,
      project: { midi: 'test.mid' },
      track: {
        a: { instrument: '../bank/kit.sfz', midi: 0 },
        b: { audio: '../s.wav', start: { seconds: 0.5 } },
      },
    },
  })
  await song.save()
  const copy = await ProjectDocument.load({
    file: 'music/test.msx',
    provider,
  })
  expect(copy.data).toEqual(song.document.data)
  await song.saveAs({ file: 'remix/v2.msx' })
  const other = await engine.load({ file: 'remix/v2.msx' })
  expect(other.files).toEqual(song.files)
  expect(other.midi?.ppq).toBe(960)
  await Promise.all([song.preload(), song.preload(), other.preload()])
  expect(engine.samples.stats().cachedSamples).toBe(1)
  await song.dispose()
  engine.samples.releaseUnused()
  expect(engine.samples.stats().referencedSamples).toBe(1)
  await other.dispose()
  engine.samples.releaseUnused()
  expect(engine.samples.stats().cachedSamples).toBe(0)
  await engine.dispose()
  await expect(engine.load({ file: 'music/test.msx' })).rejects.toThrow(/disposed/)
})

it('decodes once, retries failures and reloads changed samples', async () => {
  const provider = new MemoryProvider(),
    manager = new SampleManager({ provider }),
    o = { file: 'a.wav', provider }
  await expect(manager.load(o)).rejects.toThrow()
  await new AudioSample([Float32Array.of(0.5)], 44100).save(o)
  const spy = vi.spyOn(provider, 'read')
  const [a, b] = await Promise.all([manager.load(o), manager.load({ ...o, file: './a.wav' })])
  expect(a).toBe(b)
  expect(spy).toHaveBeenCalledTimes(1)
  await new AudioSample([Float32Array.of(0.25)], 44100).save(o)
  expect((await manager.reload(o)).channels[0][0]).toBe(0.25)
  expect(a.channels[0][0]).toBe(0.5)
})

it('reports references at the file containing the error', async () => {
  const provider = new MemoryProvider(),
    engine = new MusicEngine({ provider })
  await provider.write('kit.sfz', new TextEncoder().encode('<region> sample=missing.wav'))
  await new ProjectDocument({
    version: 1,
    project: { midi: 'bad.mid' },
    track: { a: { midi: 0, instrument: 'kit.sfz' } },
  }).save({ file: 'bad.msx', provider })
  const report = await engine.validate({ file: 'bad.msx' })
  expect(report.valid).toBe(false)
  expect(report.errors.map((e) => e.parameter)).toEqual(['project.midi', 'line 1 sample'])
  expect(report.errors[1].file).toMatch(/kit.sfz/)
})

it('does not rewrite unchanged MIDI during a metadata save', async () => {
  const provider = new MemoryProvider(),
    engine = new MusicEngine({ provider })
  await new MidiFile().save({ file: 'a.mid', provider })
  await new ProjectDocument({
    version: 1,
    project: { midi: 'a.mid' },
    track: {},
  }).save({ file: 'a.msx', provider })
  const song = await engine.load({ file: 'a.msx' })
  const spy = vi.spyOn(provider, 'write')
  song.document.data.project.title = 'New title'
  await song.save()
  expect(spy).toHaveBeenCalledTimes(1)
  expect(spy.mock.calls[0][0]).toMatch(/a.msx/)
})

it('migrates a legacy TOML project to an MSX copy without changing the source or version', async () => {
  const provider = new MemoryProvider()
  const engine = new MusicEngine({ provider })
  const original = 'format = "libmsx"\nversion = 1\n[project]\n[track]'
  await provider.write('legacy.toml', new TextEncoder().encode(original))
  const song = await engine.load({ file: 'legacy.toml' })
  await expect(song.saveAs({ file: 'copy.toml' })).rejects.toThrow(/\.msx/)
  await song.saveAs({ file: 'copy.msx' })
  const text = new TextDecoder()
  expect(text.decode(await provider.read('legacy.toml'))).toBe(original)
  expect(text.decode(await provider.read('copy.msx'))).toMatch(/^mimetype = "application\/msx\+toml"\nversion = 1\n/)
  await engine.dispose()
})
