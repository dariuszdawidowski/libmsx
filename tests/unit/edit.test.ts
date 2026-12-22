import { expect, it } from 'vitest'
import { MidiFile, MidiTrack } from '../../src/midi.js'

const grid = { ticks: 8160 }

function pattern() {
  const track = new MidiTrack()
  for (const [i, ticks] of [3, 8180, 16317, 24500].entries())
    track.add({ note: 36 + i, velocity: 100, start: { ticks }, duration: { ticks: 70 } })
  return track
}

it('moves complete pairs by onset and round-trips release data at high PPQ', () => {
  const track = pattern()
  track.events.push({ type: 'endOfTrack', tick: 24570 })
  const range = { start: { ticks: 8180 }, end: { ticks: 16317 } }
  expect(track.transpose({ semitones: 12, range })).toBe(1)
  track.update({ range, releaseVelocity: 48, channel: 2, velocity: 99, duration: { ticks: 90 } })
  track.shift({ ticks: -4, range })
  track.shift({ ticks: 12, range: { note: 39 } })
  expect(track.events.at(-1)?.tick).toBe(24582)
  const midi = new MidiFile({ ppq: 32640, tracks: [track] })
  expect(MidiFile.parse(midi.encode()).tracks[0].notes[1]).toEqual({
    note: 49,
    velocity: 99,
    channel: 2,
    startTick: 8176,
    durationTicks: 90,
    releaseVelocity: 48,
  })
  expect(track.remove({ range: { channel: 2 } })).toBe(1)
  expect(track.notes.map((n) => n.note)).toEqual([36, 38, 39])
})

it('preserves controllers, unpaired events and equal-tick ordering', () => {
  const track = new MidiTrack([
    { type: 'controller', tick: 0, channel: 1, controllerType: 1, value: 31 },
    { type: 'noteOn', tick: 2, channel: 1, noteNumber: 60, velocity: 127 },
    { type: 'noteOn', tick: 5, channel: 1, noteNumber: 60, velocity: 0 },
    { type: 'noteOn', tick: 7, channel: 1, noteNumber: 62, velocity: 1 },
  ])
  track.quantize({ grid: { ticks: 8 } })
  expect(track.events.map((e) => e.tick)).toEqual([0, 0, 3, 7])
  expect(track.events[0].type).toBe('controller')
  expect(track.notes[0].durationTicks).toBe(3)
})

it('rejects invalid batches and changed FIFO pairings without partial writes', () => {
  const track = pattern()
  const before = structuredClone(track.events)
  expect(() => track.transpose({ semitones: 90 })).toThrow()
  expect(() => track.shift({ ticks: -4 })).toThrow()
  expect(() => track.quantize({ grid, strength: 1.2 })).toThrow()
  expect(track.events).toEqual(before)
  track.update({ range: { note: 36 }, duration: { ticks: 10000 } })
  expect(() => track.update({ range: { note: 37 }, note: 36 })).toThrow(/pairing/)
  expect(track.notes[1].note).toBe(37)
})

it('applies partial quantization and swing without changing durations', () => {
  const track = pattern()
  track.quantize({ grid, strength: 0.5 })
  expect(track.notes.map((n) => n.startTick)).toEqual([2, 8170, 16319, 24490])
  track.swing({ grid, ratio: 0.625 })
  expect(track.notes.map((n) => n.startTick)).toEqual([2, 10210, 16319, 26530])
  expect(track.notes.every((n) => n.durationTicks === 70)).toBe(true)
})

it('transfers repeating microtiming across resolutions and averages repeated slots', () => {
  const track = pattern()
  const groove = track.extractGroove({ grid, steps: 4 })
  const target = pattern()
  target.quantize({ grid })
  target.applyGroove({ grid, groove })
  expect(target.notes).toEqual(track.notes)
  track.shift({ ticks: -20, range: { note: 38 } })
  const two = track.extractGroove({ grid, steps: 2 })
  expect(two.offsets).toEqual([-10 / 8160, 20 / 8160])
  target.quantize({ grid })
  target.applyGroove({ grid: { ticks: 4080 }, groove: two })
  expect(target.notes[1].startTick).toBe(8155)
})

it('repeats seeded humanization and respects bounds', () => {
  const a = pattern(),
    b = pattern()
  for (const track of [a, b]) track.humanize({ ticks: 30, velocity: 50, seed: 42 })
  expect(a.notes).toEqual(b.notes)
  expect(a.notes).not.toEqual(pattern().notes)
  expect(a.notes.every((n) => n.velocity >= 50 && n.velocity <= 127 && n.startTick >= 0)).toBe(true)
})
