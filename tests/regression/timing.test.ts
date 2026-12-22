import { it, expect } from 'vitest'
import { MidiFile, MidiTrack } from '../../src/index.js'
it('preserves microtiming across repeated SMF round trips without the optional example', () => {
    const track = new MidiTrack()
    for (const tick of [1, 8162, 16319, 24477, 32641, 40809]) {
        track.add({
            note: 36,
            velocity: 100,
            start: { ticks: tick },
            duration: { ticks: 3 },
        })
    }
    let file = new MidiFile({ ppq: 32640, bpm: 87, tracks: [track] })
    const expected = track.notes.map((n) => n.startTick)
    for (let i = 0; i < 5; i++) file = MidiFile.parse(file.encode())
    expect(file.tracks[0].notes.map((n) => n.startTick)).toEqual(expected)
    expect(file.map.time({ ticks: 32641 }).frames).toBe(
        Math.round((32641 * 689655 * 44100) / 32640 / 1e6),
    )
})
