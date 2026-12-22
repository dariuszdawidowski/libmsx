import { it, expect, describe } from 'vitest'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import {
    MusicEngine,
    MidiFile,
    SfzDocument,
    AudioSample,
} from '../../src/index.js'
const root = 'examples/Off-Center/'
describe.skipIf(!existsSync(root + 'Off-Center-SFZ.mid'))('Off Center', () => {
    it('retains the original event timeline across all nine tracks', async () => {
        const midi = await MidiFile.load({ file: root + 'Off-Center-SFZ.mid' })
        expect(midi.ppq).toBe(32640)
        expect(midi.format).toBe(1)
        expect(midi.tracks.map((t) => t.notes.length)).toEqual([
            0, 152, 136, 304, 146, 452, 167, 32, 60,
        ])
        const ticks = midi.tracks.map((t) => t.events.map((e) => e.tick))
        expect(
            createHash('sha256').update(JSON.stringify(ticks)).digest('hex'),
        ).toBe(
            '3e5fdf36c11316c287216950c67366844ebcfa4352c0341c4802cc517a7bde94',
        )
        expect(MidiFile.parse(midi.encode()).tracks).toEqual(midi.tracks)
        const map = midi.map
        for (const tick of ticks.flat())
            expect(map.time({ ticks: tick }).frames).toBe(
                Math.round((tick * 689655 * 44100) / 32640 / 1e6),
            )
    })
    it('maps percussion variants and decodes all original samples', async () => {
        const engine = new MusicEngine(),
            song = await engine.load({ file: root + 'off-center.toml' })
        expect(song.files).toHaveLength(88)
        expect(
            [...song.instruments.values()].flatMap((i) => i.regions),
        ).toHaveLength(89)
        const drums = (
            await SfzDocument.load({ file: root + 'Instruments/Drums-All.sfz' })
        ).compile()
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
                expect(region.sample).toMatch(
                    '-' + (key === 43 ? 40 : key === 48 ? 44 : key) + '.wav',
                )
                expect(region.velocityCurve[64]).toBeCloseTo(64 / 127)
            }
        }
        await song.preload()
        for (const file of song.files.filter(
            (f) => !f.endsWith('09-Noise.wav'),
        )) {
            const sample = await engine.samples.load({ file })
            expect([
                sample.sampleRate,
                sample.bitDepth,
                sample.channels.length,
            ]).toEqual([44100, 24, 1])
        }
        expect(engine.samples.stats().cachedSamples).toBe(88)
        expect(
            (await AudioSample.load({ file: root + 'Reference.wav' })).channels,
        ).toHaveLength(2)
        await engine.dispose()
    }, 30000)
})
