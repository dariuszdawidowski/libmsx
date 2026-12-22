import { it, expect } from 'vitest'
import {
    createEffect,
    ProjectDocument,
    type EffectSettings,
} from '../../src/index.js'

const sampleRate = 48000
const chain: EffectSettings[] = [
    { type: 'equalizer', frequency: 2000, q: 0.7, gain: 6 },
    { type: 'compressor', threshold: -20, ratio: 4, attack: 1, release: 30 },
    { type: 'saturation', drive: 0.4 },
    { type: 'stereoWidth', width: 1.6 },
    { type: 'softClipper', gain: 6, ceiling: -2 },
]
it.each(chain)(
    'keeps state across blocks, resets and bypasses $type',
    (effect) => {
        const dsp = createEffect({ effect: { ...effect }, sampleRate })
        expect(dsp.latencyFrames).toBe(0)
        const source = Float32Array.from(
            { length: 513 },
            (_, i) => Math.sin(i * 0.27) * 0.9,
        )
        const l = source.slice(),
            r = source.slice().reverse()
        const dry = r.slice()
        dsp.process(l, r, l.length)
        expect(l.every(Number.isFinite)).toBe(true)
        expect(l).not.toEqual(source)
        dsp.reset()
        const a = source.slice(),
            b = dry.slice()
        for (let i = 0; i < a.length; i += 31)
            dsp.process(
                a.subarray(i),
                b.subarray(i),
                Math.min(31, a.length - i),
            )
        expect(a).toEqual(l)
        expect(b).toEqual(r)
        const bypass = createEffect({
            effect: { ...effect, bypass: true },
            sampleRate,
        })
        bypass.process(a, b, a.length)
        expect(a).toEqual(l)
        expect(b).toEqual(r)
    },
)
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
    const l = Float32Array.from({ length: 4800 }, (_, i) =>
            Math.sin((i * Math.PI) / 24),
        ),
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
    expect(
        ProjectDocument.parse({ text: project.stringify() }).data.master
            ?.effect,
    ).toEqual(chain)
    for (const field of ['ratio=0', 'attack=nan', 'lookahead=4', 'bypass=1']) {
        expect(() =>
            ProjectDocument.parse({
                text:
                    'version=1\n[project]\n[track]\n[[master.effect]]\ntype="compressor"\n' +
                    field,
            }),
        ).toThrow(/master.effect\[0\]/)
    }
})
