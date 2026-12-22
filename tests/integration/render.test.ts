import { it, expect } from 'vitest'
import {
    MusicEngine,
    MemoryProvider,
    AudioSample,
    MidiFile,
    MidiTrack,
    type Event,
    type RenderOptions,
} from '../../src/index.js'

const rate = 8000
const at = (frames: number) => ({ frames, sampleRate: rate })
function on(tick: number, noteNumber = 60, velocity = 127): Event {
    return { tick, type: 'noteOn', channel: 0, noteNumber, velocity }
}
function off(tick: number, noteNumber = 60): Event {
    return { tick, type: 'noteOff', channel: 0, noteNumber, velocity: 0 }
}
function pedal(tick: number, value: number): Event {
    return { type: 'controller', controllerType: 64, tick, channel: 0, value }
}
async function setup(
    sfz: string,
    events: Event[],
    values = [1, 1, 1, 1, 1, 1, 1, 1],
) {
    const provider = new MemoryProvider()
    const engine = new MusicEngine({ provider, sampleRate: rate })
    await new AudioSample([Float32Array.from(values)], rate).save({
        file: 'a.wav',
        bitDepth: '32f',
        provider,
    })
    await provider.write(
        'bank.sfz',
        new TextEncoder().encode('<global> sample=a.wav pan=-100\n' + sfz),
    )
    const midi = new MidiFile({
        ppq: 4000,
        tracks: [new MidiTrack([...events, { type: 'endOfTrack', tick: 40 }])],
    })
    const song = await engine.create({
        file: 'song.toml',
        midi,
        data: {
            version: 1,
            project: { midi: 'song.mid' },
            track: { keys: { midi: 0, instrument: 'bank.sfz', bus: 'a' } },
            bus: { a: { bus: 'b' }, b: {} },
        },
    })
    async function left(options: RenderOptions = {}) {
        return [...(await song.renderToBuffer(options)).channels[0]]
    }
    return { song, engine, provider, left }
}
it('dispatches simultaneous and submillisecond notes inside a block and on its boundary', async () => {
    const { song, left } = await setup(
        '<region> key=60 loop_mode=one_shot',
        [on(1), off(2), on(3), on(3), on(4)],
        [1],
    )
    const expected = await left({ blockSize: 40 })
    expect(expected.slice(0, 6)).toEqual([0, 1, 0, 2, 1, 0])
    for (const blockSize of [1, 3, 4, 7, 128])
        expect(await left({ blockSize })).toEqual(expected)
    expect(await left({ start: at(2), end: at(5) })).toEqual([0, 2, 1])
    const p = await song.processor({ blockSize: 4 })
    const l = new Float32Array(5),
        r = l.slice()
    l[4] = 7
    p.process(l, r, 4)
    expect([...l]).toEqual([0, 1, 0, 2, 7])
    expect(p.meter().peakLeft).toBe(2)
    expect(p.meter('b').rmsLeft).toBeCloseTo(Math.sqrt(5 / 4))
})
it('sustains a loop through CC64 then exits to the sample tail', async () => {
    const { left } = await setup(
        '<region> key=60 loop_mode=loop_sustain loop_start=1 loop_end=2 ampeg_release=0.0005',
        [on(0), pedal(1, 127), off(2), pedal(4, 0)],
        [1, 2, 3, 4, 5],
    )
    expect((await left()).slice(0, 8)).toEqual([1, 2, 3, 2, 3, 3, 2.5, 0])
})
it('applies delay, attack, hold, decay, sustain and release on a continuous loop', async () => {
    const { left } = await setup(
        '<region> key=60 loop_mode=loop_continuous ampeg_delay=0.000125 ampeg_attack=0.00025 ampeg_hold=0.000125 ampeg_decay=0.00025 ampeg_sustain=50 ampeg_release=0.00025',
        [on(0), off(8)],
        [1],
    )
    expect((await left()).slice(0, 11)).toEqual([
        0, 0, 0.5, 1, 1, 0.75, 0.5, 0.5, 0.5, 0.25, 0,
    ])
    expect(await left({ start: at(5), end: at(10) })).toEqual([
        0.75, 0.5, 0.5, 0.5, 0.25,
    ])
})
it('applies SFZ sequencing and choke groups', async () => {
    const { left } = await setup(
        '<group> key=60 seq_length=2 off_by=4 loop_mode=one_shot\n<region> seq_position=1 end=0\n<region> seq_position=2 offset=1\n<group> key=61\n<region> group=4 end=0',
        [on(0), on(2), on(4, 61), on(6)],
        [1, 2, 3, 4, 5],
    )
    expect((await left()).slice(0, 8)).toEqual([1, 0, 2, 3, 1, 0, 1, 0])
})
it('picks repeatable random layers and preserves the sequence across block sizes', async () => {
    const { left } = await setup(
        '<region> key=60 hirand=0.5 end=0\n<region> key=60 lorand=0.5 offset=1',
        Array.from({ length: 32 }, (_, i) => on(i)),
        [1, 2],
    )
    const a = await left({ seed: 50, blockSize: 1 })
    expect(await left({ seed: 50, blockSize: 13 })).toEqual(a)
    expect(await left({ seed: 51 })).not.toEqual(a)
    expect(new Set(a)).toEqual(new Set([0, 1, 2]))
})
it('steals deterministically without releasing the wrong overlapping trigger', async () => {
    const { song, left } = await setup('<region> key=60', [
        on(0),
        on(1),
        off(2),
        off(4),
    ])
    expect((await left({ polyphony: 1 })).slice(0, 5)).toEqual([1, 1, 1, 1, 0])
    const p = await song.processor({ polyphony: 1 })
    p.process(new Float32Array(8), new Float32Array(8), 8)
    expect(p.stolenVoices).toBe(1)
})
it('interpolates transposed samples and applies pitch bend to active voices', async () => {
    const { left } = await setup(
        '<region> key=60 transpose=-12',
        [on(0), { type: 'pitchBend', tick: 2, channel: 0, value: -8192 }],
        [0, 1, 2, 3, 4],
    )
    const c = await left()
    expect(c.slice(0, 3)).toEqual([0, 0.5, 1])
    expect(c[3]).toBeCloseTo(1 + 0.5 * 2 ** (-2 / 12))
})
it('mixes nested groups, velocity layers, mute and master gain, then exports WAV', async () => {
    const { song, provider, left } = await setup(
        '<region> key=60 lovel=100 amp_velcurve_100=0.5',
        [on(0, 60, 99), on(2, 60, 100)],
        [1],
    )
    song.track('keys').gain = -6
    song.bus('a').gain = -3
    song.master.gain = -3
    expect((await left())[2]).toBeCloseTo(0.5 * 10 ** (-12 / 20))
    await song.render({ file: 'mix.wav', bitDepth: 24 })
    const result = await AudioSample.load({ file: 'mix.wav', provider })
    expect(result.channels[0][2]).toBeCloseTo(0.5 * 10 ** (-12 / 20))
    expect(result.channels[1].every((x) => x === 0)).toBe(true)
    song.bus('b').mute = true
    expect((await left()).every((x) => x === 0)).toBe(true)
})
it('positions stereo audio without a MIDI grid and respects solo and track selection', async () => {
    const provider = new MemoryProvider(),
        engine = new MusicEngine({ provider, sampleRate: rate })
    await new AudioSample(
        [Float32Array.of(1, 0.5), Float32Array.of(0.25, 0.125)],
        4000,
    ).save({ file: 'a.wav', provider, bitDepth: '32f' })
    const song = await engine.create({
        file: 's.toml',
        data: {
            version: 1,
            project: {},
            track: {
                a: {
                    audio: 'a.wav',
                    start: { milliseconds: 0.375 },
                    solo: true,
                },
                b: { audio: 'a.wav' },
            },
        },
    })
    const pcm = await song.renderToBuffer()
    expect([...pcm.channels[0]]).toEqual([0, 0, 0, 1, 0.75, 0.5, 0.5])
    expect(pcm.channels[1][3]).toBe(0.25)
    song.track('a').solo = false
    song.track('b').pan = 1
    const selected = await song.renderToBuffer({
        tracks: ['b'],
        tailSeconds: 0.001,
    })
    expect(selected.frameCount).toBe(15)
    expect(selected.channels[0].every((x) => x === 0)).toBe(true)
    expect(selected.channels[1][0]).toBe(0.25)
    await expect(song.renderToBuffer({ tracks: ['missing'] })).rejects.toThrow(
        /Unknown track/,
    )
})
it('prevents a muted bus or excluded track stealing from an audible part', async () => {
    const provider = new MemoryProvider(),
        engine = new MusicEngine({ provider, polyphony: 1, sampleRate: rate })
    await new AudioSample([Float32Array.of(1, 0.75, 0.5, 0.25)], rate).save({
        file: 'a.wav',
        bitDepth: '32f',
        provider,
    })
    await provider.write(
        'bank.sfz',
        new TextEncoder().encode('<region> key=60 sample=a.wav pan=-100'),
    )
    const midi = new MidiFile({
        ppq: 4000,
        tracks: [
            new MidiTrack([on(0), off(4)]),
            new MidiTrack([on(1), off(4)]),
        ],
    })
    const song = await engine.create({
        file: 'song.toml',
        midi,
        data: {
            version: 1,
            project: { midi: 'a.mid' },
            track: {
                a: { midi: 0, instrument: 'bank.sfz' },
                b: { midi: 1, instrument: 'bank.sfz', bus: 'muted' },
            },
            bus: { muted: { mute: true } },
        },
    })
    expect(song.time({ ticks: 4 }).frames).toBe(4)
    expect([...(await song.renderToBuffer()).channels[0]]).toEqual([
        1, 0.75, 0.5, 0.25,
    ])
    song.bus('muted').mute = false
    expect([
        ...(await song.renderToBuffer({ tracks: ['a'] })).channels[0],
    ]).toEqual([1, 0.75, 0.5, 0.25])
    expect([...(await song.renderToBuffer()).channels[0]]).toEqual([
        1, 1, 0.75, 0.5,
    ])
})

it.each([0, -3, -4.5, -6] as const)(
    'uses %s dB pan law at center and unity at the edges',
    async (panLaw) => {
        const { song } = await setup(
            '<region> key=60 pan=0\n<region> key=61 pan=-100\n<region> key=62 pan=100',
            [on(0), on(1, 61), on(2, 62)],
            [1],
        )
        const [l, r] = (await song.renderToBuffer({ panLaw })).channels
        const center = panLaw === -3 ? Math.SQRT1_2 : 10 ** (panLaw / 20)
        expect(l[0]).toBeCloseTo(center, 6)
        expect(r[0]).toBeCloseTo(center, 6)
        expect([l[1], r[1], l[2], r[2]]).toEqual([1, 0, 0, 1])
    },
)
it('resolves render, project and engine pan laws in order, leaving stereo unchanged', async () => {
    const provider = new MemoryProvider()
    const engine = new MusicEngine({ provider, panLaw: -6, sampleRate: rate })
    for (const channels of [1, 2])
        await new AudioSample(
            [Float32Array.of(1), Float32Array.of(0.25)].slice(0, channels),
            rate,
        ).save({ file: channels + '.wav', provider, bitDepth: '32f' })
    const song = await engine.create({
        file: 'p.toml',
        data: {
            version: 1,
            project: {},
            track: {
                mono: { audio: '1.wav' },
                stereo: { audio: '2.wav', start: at(1) },
            },
        },
    })
    expect((await song.renderToBuffer()).channels[0][0]).toBeCloseTo(
        10 ** (-6 / 20),
    )
    song.master.panLaw = 0
    await song.save()
    const copy = await engine.load({ file: 'p.toml' })
    const pcm = await copy.renderToBuffer()
    expect([...pcm.channels[0]]).toEqual([1, 1])
    expect([...pcm.channels[1]]).toEqual([1, 0.25])
    const override = await copy.renderToBuffer({ panLaw: -3 })
    expect(override.channels[0][0]).toBeCloseTo(Math.SQRT1_2)
    expect(override.channels[1][1]).toBe(0.25)
    await provider.write(
        'bad.toml',
        new TextEncoder().encode(
            'version=1\n[project]\n[track]\n[master]\npanLaw=-9',
        ),
    )
    await expect(engine.load({ file: 'bad.toml' })).rejects.toThrow(
        /master.panLaw/,
    )
    await engine.dispose()
})

it('routes inserts through track, bus and master in order with exact bypass', async () => {
    const { song } = await setup('<region> key=60', [on(0)], [0.25])
    const dry = await song.renderToBuffer()
    song.track('keys').effect = [{ type: 'stereoWidth', width: 0 }]
    song.bus('a').effect = [{ type: 'compressor', ratio: 1, makeup: 6 }]
    song.master.effect = [{ type: 'softClipper', ceiling: -18, knee: 0 }]
    expect((await song.processor()).latencyFrames).toBe(0)
    const wet = await song.renderToBuffer()
    expect(wet.channels[0][0]).toBeCloseTo(10 ** (-18 / 20), 6)
    expect(wet.channels[0]).toEqual(wet.channels[1])
    expect((await song.renderToBuffer({ effects: false })).channels).toEqual(
        dry.channels,
    )
    song.master.effect[0].bypass = true
    expect((await song.renderToBuffer()).channels[1][0]).toBeCloseTo(
        0.125 * 10 ** 0.3,
        6,
    )
})
