import { expect, it } from 'vitest'
import { AudioSample, MusicEngine, MemoryProvider, ProjectDocument, type ProjectData } from '../../src/index.js'

async function setup(data: Omit<ProjectData, 'version' | 'project'>) {
  const provider = new MemoryProvider()
  const engine = new MusicEngine({ provider, sampleRate: 8000, panLaw: 0 })
  await new AudioSample([Float32Array.of(1, 0, 0, 0, 0, 0, 0, 0)], 8000).save({
    provider,
    file: 'impulse.wav',
    bitDepth: '32f',
  })
  await new AudioSample([new Float32Array(8).fill(1)], 8000).save({ provider, file: 'tone.wav', bitDepth: '32f' })
  const doc = new ProjectDocument({ version: 1, project: {}, ...data })
  const copy = ProjectDocument.parse({ text: doc.stringify() })
  expect(copy.data).toEqual(doc.data)
  const song = await engine.create({ file: 'test.msx', data: copy.data })
  return { song, engine }
}

it('uses a current-frame post-fader sidechain even if the destination comes first', async () => {
  const { song, engine } = await setup({
    track: {
      key: { audio: 'impulse.wav', bus: 'detector', pan: 1 },
      bass: {
        audio: 'tone.wav',
        pan: -1,
        effect: [{ type: 'compressor', threshold: -20, ratio: 2, attack: 0, release: 0, sidechain: 'detector' }],
      },
    },
    bus: { detector: { gain: -6 } },
  })
  for (const blockSize of [1, 3, 128]) {
    const [l, r] = (await song.renderToBuffer({ blockSize })).channels
    expect(l[0]).toBeCloseTo(10 ** (-7 / 20))
    expect(l[1]).toBe(1)
    expect(r[0]).toBeCloseTo(10 ** (-6 / 20))
    expect(r[1]).toBe(0)
  }
  const stem = await song.renderToBuffer({ tracks: ['bass'] })
  expect(stem.channels[0][0]).toBe(1)
  await engine.dispose()
})

it('routes post-fader sends through wet returns with mute, solo and dry export', async () => {
  const { song, engine } = await setup({
    track: { a: { audio: 'impulse.wav', gain: -6, send: [{ bus: 'echo', gain: -6 }] } },
    bus: { echo: { effect: [{ type: 'delay', time: 0.25, mix: 1, feedback: 0 }] } },
  })
  const pcm = async () => (await song.renderToBuffer({ blockSize: 3 })).channels[0]
  const mixed = await pcm()
  expect(mixed[0]).toBeCloseTo(10 ** (-6 / 20))
  expect(mixed[2]).toBeCloseTo(10 ** (-12 / 20))
  for (const options of [{ effects: false }, { sharedEffects: false }]) {
    const dry = (await song.renderToBuffer(options)).channels[0]
    expect(dry[0]).toBe(mixed[0])
    expect(dry[2]).toBe(0)
  }
  song.bus('echo').solo = true
  expect((await pcm())[0]).toBe(0)
  expect((await pcm())[2]).toBe(mixed[2])
  song.track('a').mute = true
  expect((await pcm()).every((x) => x === 0)).toBe(true)
  await engine.dispose()
})

it('automates track, bus and master at exact frames across slices and block sizes', async () => {
  const { song, engine } = await setup({
    track: {
      a: {
        audio: 'tone.wav',
        bus: 'mix',
        automation: {
          pan: [
            { seconds: 0, value: -1 },
            { seconds: 0.0005, value: 1 },
          ],
        },
      },
    },
    bus: {
      mix: {
        automation: {
          gain: [
            { seconds: 0, value: 0 },
            { seconds: 0.0005, value: -12 },
          ],
        },
      },
    },
    master: {
      automation: {
        gain: [
          { seconds: 0.00025, value: -6, curve: 'step' },
          { seconds: 0.00075, value: 0 },
        ],
      },
    },
  })
  const full = (await song.renderToBuffer({ blockSize: 8 })).channels
  expect(full[0][0]).toBe(1)
  expect(full[1][0]).toBe(0)
  expect(full[1][1]).toBeCloseTo(0.5 * 10 ** (-3 / 20))
  expect(full[1][2]).toBeCloseTo(10 ** (-12 / 20))
  expect(full[1][5]).toBeCloseTo(10 ** (-18 / 20))
  expect(full[1][6]).toBeCloseTo(10 ** (-12 / 20))
  expect((await song.renderToBuffer({ blockSize: 1 })).channels).toEqual(full)
  expect((await song.renderToBuffer({ start: { seconds: 0.000375 }, blockSize: 2 })).channels).toEqual(
    full.map((c) => c.slice(3)),
  )
  await engine.dispose()
})

it('validates cycles across sends, main paths and detectors before loading assets', () => {
  const data = { version: 1, project: {}, track: { a: { audio: 'a.wav', bus: 'group' } } } as const
  const invalid: NonNullable<ProjectData['bus']>[] = [
    { group: { send: [{ bus: 'fx' }] }, fx: { bus: 'group' } },
    { group: { effect: [{ type: 'compressor', sidechain: 'missing' }] } },
    { group: { send: [{ bus: 'missing' }] } },
    { group: { automation: { pan: [{ seconds: 0, value: 2 }] } } },
    {
      group: {
        automation: {
          gain: [
            { seconds: 2, value: 0 },
            { seconds: 1, value: 0 },
          ],
        },
      },
    },
    { group: { automation: { gain: [{ ticks: 1, value: 0 }] } } },
  ]
  for (const bus of invalid) expect(() => new ProjectDocument({ ...data, bus }, 'invalid.msx')).toThrow(/invalid.msx/)
  expect(
    () =>
      new ProjectDocument({
        ...data,
        bus: { group: {} },
        track: { a: { ...data.track.a, effect: [{ type: 'compressor', sidechain: 'group' }] } },
      }),
  ).toThrow(/cycle/)
})
