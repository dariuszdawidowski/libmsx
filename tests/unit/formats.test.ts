import { it, expect } from 'vitest'
import {
    AudioSample,
    MidiFile,
    MidiTrack,
    ProjectDocument,
    SfzDocument,
    WavCodec,
    TempoMap,
} from '../../src/index.js'
it.each([8, 16, 24, 32, '32f'] as const)('round trips %s WAV', (bitDepth) => {
    for (const count of [1, 2]) {
        const sample = new AudioSample(
            [
                Float32Array.of(-1, -0.3, 0, 0.62, 1),
                Float32Array.of(0.2, 0, -0.8, 1, 0),
            ].slice(0, count),
            48000,
        )
        const data = WavCodec.encode({ sample, bitDepth })
        const copy = WavCodec.decode(data)
        expect(copy.bitDepth).toBe(bitDepth)
        expect(copy.sampleRate).toBe(48000)
        expect(copy.channels.length).toBe(count)
        copy.channels.forEach((c, j) =>
            c.forEach((x, i) =>
                expect(Math.abs(x - sample.channels[j][i])).toBeLessThanOrEqual(
                    bitDepth === '32f' ? 0 : 2 ** (1 - bitDepth),
                ),
            ),
        )
        expect(() => WavCodec.decode(data.slice(0, -2))).toThrow()
    }
})
it('edits copies and rejects nonfinite PCM', () => {
    const s = new AudioSample([Float32Array.of(0.25, 0.5, 0.5, 0.25)], 4000)
    expect([
        ...s.normalize().fadeIn({ frames: 2 }).fadeOut({ frames: 2 })
            .channels[0],
    ]).toEqual([0, 1, 1, 0])
    expect(
        s
            .reverse()
            .trim({ start: { frames: 1 }, end: { frames: 3 } })
            .resample({ sampleRate: 8000 }).frameCount,
    ).toBe(4)
    expect(s.channels[0][0]).toBe(0.25)
    expect(() => new AudioSample([Float32Array.of(NaN)], 44100)).toThrow()
})
it('preserves same-tick order, polyphony and unknown events in type 0', () => {
    const track = new MidiTrack([
        { tick: 0, type: 'marker', text: 'intro' },
        {
            tick: 0,
            type: 'controller',
            channel: 0,
            controllerType: 64,
            value: 127,
        },
        {
            tick: 0,
            type: 'unknownMeta',
            metatypeByte: 0x55,
            data: Uint8Array.of(9),
        },
    ])
    for (const note of [38, 36])
        track.add({
            note,
            start: { ticks: 2 },
            duration: { ticks: 30 },
            velocity: 96,
        })
    const midi = new MidiFile({ format: 0, ppq: 32640, tracks: [track] })
    const bytes = midi.encode(),
        copy = MidiFile.parse(bytes)
    expect(copy.tracks[0].notes.map((n) => n.note)).toEqual([38, 36])
    expect(copy.tracks[0].events.map((e) => e.type)).toEqual([
        'marker',
        'controller',
        'unknownMeta',
        'noteOn',
        'noteOn',
        'noteOff',
        'noteOff',
        'endOfTrack',
    ])
    expect(copy.encode()).toEqual(bytes)
    expect(() => MidiFile.parse(bytes.slice(0, -1))).toThrow()
})
it('uses all tempo and meter changes and resolves submillisecond offsets', () => {
    const map = new TempoMap(32640, [
        { type: 'setTempo', tick: 32640, microsecondsPerBeat: 1000000 },
        {
            type: 'timeSignature',
            tick: 130560,
            numerator: 3,
            denominator: 8,
            metronome: 24,
            thirtyseconds: 8,
        },
    ])
    expect(map.time({ ticks: 65280 }).seconds).toBe(1.5)
    expect(map.time({ seconds: 1.5 }).ticks).toBe(65280)
    expect(map.time({ bar: 3 }).ticks).toBe(179520)
    expect(map.time({ ticks: 179520 }).bar).toBe(3)
    expect(map.time({ ticks: 2 }).milliseconds).toBeCloseTo(0.030637, 5)
    expect(map.time({ frames: 66150, sampleRate: 44100 }).ticks).toBe(65280)
})
it('inherits SFZ and preserves unknown opcodes and paths', () => {
    const doc = SfzDocument.parse({
        text: '<control> default_path=My Kit\\\n<global> volume=-5 key=C4\n<group> lovel=40 // hi\n<region> sample=Low Snare.wav pan=5 foo=42\n<group> key=D4\n<region> sample=a.wav',
    })
    const d = doc.compile()
    expect(d.keys[60][0]).toMatchObject({
        sample: 'My Kit/Low Snare.wav',
        lovel: 40,
        values: { volume: -5, pan: 5 },
    })
    expect(d.keys[62][0].lovel).toBe(1)
    expect(d.warnings).toHaveLength(1)
    expect(SfzDocument.parse({ text: doc.stringify() }).stringify()).toBe(
        doc.stringify(),
    )
    expect(() =>
        SfzDocument.parse({ text: '<region> key=140 sample=a' }).compile(),
    ).toThrow(/key/)
})
it.each([
    'gain=30',
    'pan=nan',
    'bus="x"',
    'start={seconds=1,ticks=1}',
    'start={frames=2}',
    'midi=1',
    'foo=1',
])('rejects invalid project field %s', (field) => {
    expect(() =>
        ProjectDocument.parse({
            text: 'version=1\n[project]\n[track.a]\naudio="x"\n' + field,
        }),
    ).toThrow(/track.a/)
})
it('detects indirect bus cycles', () => {
    expect(
        () =>
            new ProjectDocument({
                version: 1,
                project: {},
                track: {},
                bus: { a: { bus: 'b' }, b: { bus: 'a' } },
            }),
    ).toThrow(/cycle/)
})
it('preserves note-on order when simultaneous notes end in reverse order', () => {
    const t = new MidiTrack()
    t.add({
        note: 64,
        velocity: 90,
        start: { ticks: 0 },
        duration: { ticks: 200 },
    })
    t.add({
        note: 61,
        velocity: 90,
        start: { ticks: 0 },
        duration: { ticks: 100 },
    })
    expect(t.notes.map((n) => n.note)).toEqual([64, 61])
})
it('retains the effective SFZ settings after regeneration', () => {
    const doc = SfzDocument.parse({
        text: '<control>default_path=Kit/\n<global> ampeg_attack=0.1 pitch_keycenter=A4\n<group> seq_length=2 group=1\n<region> sample=Hat.wav seq_position=2 loop_mode=one_shot amp_velcurve_64=0.2 off_by=1',
    })
    const before = doc.compile().regions[0]
    const after = SfzDocument.parse({ text: doc.stringify() }).compile()
        .regions[0]
    expect(after.values).toEqual(before.values)
    expect(after.values).toMatchObject({
        pitch_keycenter: 69,
        seq_length: 2,
        seq_position: 2,
        ampeg_attack: 0.1,
        group: 1,
        off_by: 1,
    })
    expect(after.velocityCurve[64]).toBeCloseTo(0.2)
    expect(after.sample).toBe('Kit/Hat.wav')
})

it('identifies libmsx projects and upgrades unmarked v1 headers on save', () => {
    const text = 'version = 1\n[project]\n[track]'
    const saved = ProjectDocument.parse({ text }).stringify()
    expect(saved.startsWith('format = "libmsx"\nversion = 1\n')).toBe(true)
    expect(ProjectDocument.parse({ text: saved }).data.format).toBe('libmsx')
    expect(() =>
        ProjectDocument.parse({ text: 'format = "other"\n' + text }),
    ).toThrow(/format/)
})
