import { it, expect } from 'vitest'
import { createEffect, ProjectDocument, type EffectSettings } from '../../src/index.js'

const sampleRate = 48000
const chain: EffectSettings[] = [
  { type: 'gain', gain: -6 },
  { type: 'panner', pan: 0.35 },
  { type: 'limiter', ceiling: -9 },
  { type: 'lowPass', frequency: 300 },
  { type: 'highPass', frequency: 3500 },
  { type: 'delay', time: 2 },
  { type: 'reverb', decay: 1.5 },
  { type: 'bitcrusher', bits: 8, hold: 3 },
  { type: 'tapeWobble', depth: 1 },
  { type: 'vinylNoise', seed: 42 },
  { type: 'equalizer', frequency: 2000, q: 0.7, gain: 6 },
  { type: 'compressor', threshold: -20, ratio: 4, attack: 1, release: 30 },
  { type: 'saturation', drive: 0.4 },
  { type: 'stereoWidth', width: 1.6 },
  { type: 'softClipper', gain: 6, ceiling: -2 },
]

it.each(chain)('keeps state across blocks, resets and bypasses $type', (effect) => {
  const dsp = createEffect({ effect: { ...effect }, sampleRate })
  expect(dsp.latencyFrames).toBe(0)
  const source = Float32Array.from({ length: 513 }, (_, i) => Math.sin(i * 0.27) * 0.9)
  const l = source.slice(),
    r = source.slice().reverse()
  const dry = r.slice()
  dsp.process(l, r, l.length)
  expect(l.every(Number.isFinite)).toBe(true)
  expect(l).not.toEqual(source)
  dsp.reset()
  const a = source.slice(),
    b = dry.slice()
  for (let i = 0; i < a.length; i += 31) dsp.process(a.subarray(i), b.subarray(i), Math.min(31, a.length - i))
  expect(a).toEqual(l)
  expect(b).toEqual(r)
  const bypass = createEffect({
    effect: { ...effect, bypass: true },
    sampleRate,
  })
  bypass.process(a, b, a.length)
  expect(a).toEqual(l)
  expect(b).toEqual(r)
})

it('uses a linked peak detector and preserves stereo ratios with no lookahead', () => {
  const dsp = createEffect({
    sampleRate,
    effect: {
      type: 'compressor',
      threshold: -12,
      ratio: 2,
      attack: 0,
      release: 0,
    },
  })
  const l = Float32Array.of(1, 0.01),
    r = Float32Array.of(0.25, 0)
  dsp.process(l, r, 1)
  expect(l[0]).toBeCloseTo(10 ** (-6 / 20), 6)
  expect(r[0]).toBeCloseTo(l[0] / 4, 6)
  expect(l[1]).toBe(Math.fround(0.01))
})

it('limits positive and negative samples and leaves low signals linear', () => {
  const dsp = createEffect({
    sampleRate,
    effect: { type: 'softClipper', ceiling: -3, knee: 4 },
  })
  const l = Float32Array.of(100, -100, 0.01),
    r = l.slice()
  dsp.process(l, r, 3)
  expect(l[0]).toBeLessThan(10 ** (-3 / 20))
  expect(l[1]).toBe(-l[0])
  expect(l[2]).toBe(Math.fround(0.01))
})

it('keeps the mid signal when collapsing the side channel', () => {
  const l = Float32Array.of(1, 0.4),
    r = Float32Array.of(-0.5, 0.4)
  createEffect({
    sampleRate,
    effect: { type: 'stereoWidth', width: 0 },
  }).process(l, r, 2)
  expect(l).toEqual(Float32Array.of(0.25, 0.4))
  expect(l).toEqual(r)
})

it('sets EQ gain at the center frequency without crosstalk', () => {
  const l = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((i * Math.PI) / 24)),
    r = new Float32Array(l.length)
  createEffect({
    sampleRate,
    effect: { type: 'equalizer', frequency: 1000, gain: 6 },
  }).process(l, r, l.length)
  expect(l[4812 - 48]).toBeCloseTo(10 ** 0.3, 5)
  expect(r.every((x) => x === 0)).toBe(true)
  expect(() =>
    createEffect({
      sampleRate,
      effect: { type: 'equalizer', frequency: 24000 },
    }),
  ).toThrow(/frequency/)
})

it('preserves ordered insert chains and rejects malformed parameters', () => {
  const project = new ProjectDocument({
    version: 1,
    project: {},
    track: {},
    master: { effect: chain },
  })
  expect(ProjectDocument.parse({ text: project.stringify() }).data.master?.effect).toEqual(chain)
  for (const field of ['ratio=0', 'attack=nan', 'lookahead=4', 'bypass=1']) {
    expect(() =>
      ProjectDocument.parse({
        text: 'version=1\n[project]\n[track]\n[[master.effect]]\ntype="compressor"\n' + field,
      }),
    ).toThrow(/master.effect\[0\]/)
  }
})

it('places feedback echoes exactly and discards old delay history on reset', () => {
  const fx = createEffect({ sampleRate: 1000, effect: { type: 'delay', time: 2, mix: 1, feedback: 0.5 } })
  const l = Float32Array.of(1, 0, 0, 0, 0, 0)
  const r = new Float32Array(6)
  fx.process(l, r, 6)
  expect([...l]).toEqual([0, 0, 1, 0, 0.5, 0])
  expect(r.every((x) => x === 0)).toBe(true)
  fx.reset()
  fx.process(l.fill(0), r, 6)
  expect(l.every((x) => x === 0)).toBe(true)
})

it('produces decaying stereo reflections and repeats the response after reset', () => {
  const fx = createEffect({ sampleRate: 8000, effect: { type: 'reverb', mix: 1, decay: 0.3 } })
  function impulse() {
    const l = new Float32Array(8000)
    l[0] = 1
    const r = l.slice()
    fx.process(l, r, l.length)
    return [l, r]
  }
  const [l, r] = impulse()
  expect(l[0]).toBe(0)
  expect(l.some((x) => x !== 0)).toBe(true)
  expect(l).not.toEqual(r)
  expect(l.slice(-1000).every((x) => Math.abs(x) < 0.00001)).toBe(true)
  fx.reset()
  expect(impulse()).toEqual([l, r])
})

it('filters DC and limits linked stereo peaks with no lookahead', () => {
  for (const type of ['lowPass', 'highPass'] as const) {
    const fx = createEffect({ sampleRate, effect: { type } })
    const l = new Float32Array(1000).fill(1)
    fx.process(l, l.slice(), l.length)
    expect(l.at(-1)).toBeCloseTo(type === 'highPass' ? 0 : 1, 5)
  }
  const l = Float32Array.of(2, 0.5),
    r = Float32Array.of(-1, 0.25)
  createEffect({ sampleRate, effect: { type: 'limiter', ceiling: 0, release: 0 } }).process(l, r, 2)
  expect([...l, ...r]).toEqual([1, 0.5, -0.5, 0.25])
})

it('rejects invalid DSP limits and missing detector buffers', () => {
  for (const effect of [
    { type: 'delay', feedback: 1 },
    { type: 'bitcrusher', bits: 3.5 },
    { type: 'lowPass', frequency: 24000 },
    { type: 'compressor', sidechain: 'key' },
  ] as const)
    expect(() => createEffect({ sampleRate, effect })).toThrow()
})
