import { it, expect, vi } from 'vitest'
import {
  MemoryProvider,
  MidiFile,
  MidiTrack,
  MusicEngine,
  ProjectDocument,
  AudioSample,
  type ProjectData,
} from '../../src/index.js'

async function setup() {
  const provider = new MemoryProvider()
  const engine = new MusicEngine({ provider, sampleRate: 8000, panLaw: 0 })
  const clock = new MidiFile({ ppq: 32640, bpm: 120 })
  clock.tracks[0].events.push({ type: 'setTempo', tick: 32640 * 4, microsecondsPerBeat: 250000 })
  await clock.save({ file: 'original/clock.mid', provider })
  const source = new MidiFile({ format: 0, ppq: 960, tracks: [new MidiTrack()] })
  for (const ticks of [3, 3847])
    source.tracks[0].add({ note: 60, velocity: 127, start: { ticks }, duration: { ticks: 10 } })
  await source.save({ file: 'shared/loop.mid', provider })
  await new AudioSample([Float32Array.of(1)], 8000).save({ file: 'shared/hit.wav', provider })
  await provider.write('shared/keys.sfz', new TextEncoder().encode('<region> key=60 sample=hit.wav loop_mode=one_shot'))
  const data: ProjectData = {
    version: 1,
    project: { midi: 'clock.mid', bars: 2, seed: 1994 },
    track: { keys: { midi: 0, instrument: '../shared/keys.sfz' } },
    pattern: {
      a: { midi: '../shared/loop.mid', bars: 1, track: 0 },
      b: { midi: '../shared/loop.mid', track: 0, startBar: 2, bars: 1 },
    },
    generator: { keys: { patterns: ['a', 'b'] } },
  }
  await new ProjectDocument(data).save({ file: 'original/session.msx', provider })
  return { provider, engine, data }
}

it('shares external pattern MIDI, follows host tempo and rebases references on saveAs', async () => {
  const { engine, provider } = await setup()
  const read = vi.spyOn(provider, 'read')
  const song = await engine.load({ file: 'original/session.msx' })
  expect(read.mock.calls.filter(([file]) => file.endsWith('loop.mid'))).toHaveLength(1)
  const output = song.generate()
  expect(output.ppq).toBe(32640)
  expect(output.tracks[1].notes.map((n) => n.startTick)).toEqual([102, 32640 * 4 + 238])
  const pcm = await song.renderToBuffer({ blockSize: 7 })
  expect(pcm.frameCount).toBe(24000)
  const hits = output.tracks[1].notes.map((n) => output.time({ ticks: n.startTick }, { sampleRate: 8000 }).frames)
  expect([...pcm.channels[0]].flatMap((v, i) => (v ? [i] : []))).toEqual(hits)
  await song.saveAs({ file: 'remix/v1/copy.msx' })
  const copy = await engine.load({ file: 'remix/v1/copy.msx' })
  expect(copy.generate().encode()).toEqual(output.encode())
  expect((await copy.renderToBuffer({ blockSize: 256 })).channels).toEqual(pcm.channels)
  await engine.dispose()
})

it('reports missing MIDI and invalid source track by pattern ID', async () => {
  const { engine, data, provider } = await setup()
  data.pattern!.a.midi = 'missing.mid'
  data.pattern!.b.track = 100
  await new ProjectDocument(data).save({ file: 'original/bad.msx', provider })
  const result = await engine.validate({ file: 'original/bad.msx' })
  expect(result.errors.map((e) => e.parameter)).toEqual(['pattern.a', 'pattern.b'])
  await engine.dispose()
})

it('keeps producing deterministic hits far beyond the finite preview, including silent phrases', async () => {
  const { engine, provider, data } = await setup()
  data.pattern!.rest = { track: 0, bars: 1 }
  data.generator!.keys.patterns = ['a', 'rest', 'b']
  await new ProjectDocument(data).save({ file: 'original/long.msx', provider })
  const song = await engine.load({ file: 'original/long.msx', seed: 42 })
  expect(song.seed).toBe(42)
  expect(song.phrase({ track: 'keys', bar: 1000 }).id).toBe('a')
  const processor = await song.processor({ blockSize: 1024 })
  const l = new Float32Array(1024),
    r = l.slice()
  const end = processor.at({ bar: 1001 })
  let hits = 0
  while (processor.position < end) {
    const count = Math.min(1024, end - processor.position)
    processor.process(l, r, count)
    for (let i = 0; i < count; i++) if (l[i] !== 0) hits++
  }
  expect(hits).toBe(667)
  expect(processor.position).toBe(8008000)
  await engine.dispose()
})
