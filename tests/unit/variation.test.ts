import { expect, it } from 'vitest'
import { Generator, MidiFile, MidiTrack, extractPattern, type Sequence } from '../../src/index.js'

function arrange(options: Omit<Sequence, 'patterns'>, seed = 42, starts = [10, 100, 200]) {
  const track = new MidiTrack()
  starts.forEach((ticks, i) =>
    track.add({ note: i === 1 ? 64 : 60, velocity: i === 1 ? 100 : 80, start: { ticks }, duration: { ticks: 10 } }),
  )
  const midi = new MidiFile({ ppq: 100, tracks: [track] })
  const bank = { a: extractPattern({ midi, pattern: { track: 0, bars: 1 } }) }
  const layer = new Generator({ bank, track: 'lead', seed, sequence: { patterns: ['a'], ...options } })
  return (bar = 1) => new MidiTrack(layer.perform({ bar, bank, ppq: 100 }).events).notes
}

it('cycles through source, protected accents and rests without editing the bank', () => {
  const take = arrange({ cycle: ['original', 'vary', 'rest'], variation: { probability: 0, protect: 90, melody: 1 } })
  expect(take(2).map((n) => n.note)).toEqual([64])
  expect(take(3)).toEqual([])
  expect(take(4)).toEqual(arrange({})())
  expect(take(1)).toEqual(take(4))
})

it('borrows local pitches and limits octave choices to the playable range', () => {
  expect(arrange({ variation: { melody: 1 } })().map((n) => n.note)).toEqual([64, 60, 64])
  expect(arrange({ variation: { octave: 1, low: 70, high: 84 } })().map((n) => n.note)).toEqual([72, 76, 72])
  expect(arrange({ variation: { melody: 1, octave: 1, repeat: 1 } }, 42, [10, 10])().map((n) => n.note)).toEqual([
    60, 64,
  ])
})

it('adds quiet responses only in available gaps', () => {
  const take = arrange({ variation: { repeat: 1, repeatTicks: 25 } }, 42, [10, 30, 390])
  expect(take().map((n) => [n.startTick, n.velocity])).toEqual([
    [10, 80],
    [30, 100],
    [55, 55],
    [390, 80],
  ])
})

it('preserves duration and order across random seeks and extreme deviations', () => {
  const results = new Set<string>()
  for (let seed = 0; seed < 64; seed++) {
    const take = arrange({ variation: { timing: 300, velocity: 126 } }, seed)
    const notes = take(7)
    take(99)
    expect(take(7)).toEqual(notes)
    expect(notes).toHaveLength(3)
    expect(
      notes.every(
        (n, i) =>
          n.durationTicks === 10 &&
          n.startTick >= (notes[i - 1]?.startTick ?? -10) + 10 &&
          n.startTick <= 390 &&
          n.velocity >= 1 &&
          n.velocity <= 127,
      ),
    ).toBe(true)
    results.add(JSON.stringify(notes))
  }
  expect(results.size).toBeGreaterThan(32)
})

it('rejects invalid variation settings before scheduling', () => {
  for (const variation of [
    { probability: 1.1 },
    { repeatTicks: 0 },
    { low: 70, high: 60 },
    { velocity: -1 },
    { timing: 0.1 },
  ])
    expect(() => arrange({ variation })).toThrow(/variation/)
  expect(() => arrange({ cycle: [] })).toThrow(/cycle/)
})
