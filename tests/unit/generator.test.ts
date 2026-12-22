import { expect, it } from 'vitest'
import { Generator, MidiFile, MidiTrack, ProjectDocument, extractPattern, type Sequence } from '../../src/index.js'

const bank = { a: { bars: 2 }, b: { bars: 2 }, fill: { bars: 2 } }

function layer(sequence: Sequence, seed = 1994) {
  return new Generator({ sequence, bank, track: 'kick', seed })
}

it('sequences ordered patterns and substitutes fills on phrase boundaries', () => {
  const g = layer({ patterns: ['a', 'b'], changeEvery: 4, fill: 'fill', fillEvery: 8 })
  expect(Array.from({ length: 10 }, (_, i) => g.pick({ bar: i + 1 }))).toEqual([
    'a',
    'a',
    'a',
    'a',
    'b',
    'b',
    'fill',
    'fill',
    'a',
    'a',
  ])
})

it('chooses weighted phrases by absolute index independent of seek order', () => {
  const opts = { patterns: ['a', 'b', 'fill'], weights: [3, 1, 0] }
  const g = layer(opts),
    other = layer(opts, 42)
  const ids = Array.from({ length: 512 }, (_, i) => g.pick({ bar: 1 + 2 * i }))
  expect(ids.includes('fill')).toBe(false)
  expect(ids.filter((id) => id === 'a').length).toBeGreaterThan(320)
  expect(ids.filter((id) => id === 'b').length).toBeGreaterThan(70)
  expect(ids.some((id, i) => other.pick({ bar: 1 + 2 * i }) !== id)).toBe(true)
  expect(ids.reverse()).toEqual(Array.from({ length: 512 }, (_, i) => g.pick({ bar: 1024 - i * 2 })))
})

it('clips overlapping notes FIFO, closes pedal and retains tick deviations at 32640 PPQ', () => {
  const tick = 32640 * 4
  const midi = new MidiFile({
    ppq: 32640,
    tracks: [
      new MidiTrack([
        { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 111, tick: tick + 3 },
        { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 112, tick: tick + 5 },
        { type: 'controller', channel: 0, controllerType: 64, value: 127, tick: tick + 5 },
        { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 25, tick: tick + 19 },
        { type: 'noteOn', channel: 0, noteNumber: 61, velocity: 100, tick: tick * 2 },
      ]),
    ],
  })
  const pattern = { track: 0, startBar: 2, bars: 1 }
  const clip = extractPattern({ midi, pattern })
  expect(clip.events.map((item) => item.event.tick)).toEqual([3, 5, 5, 19, tick, tick])
  expect(clip.events.map((item) => item.trigger)).toEqual([0, 1, -1, 0, 1, -1])
  expect(clip.events.at(-1)?.event).toMatchObject({ type: 'controller', value: 0 })
  expect(() => extractPattern({ midi, pattern, ppq: 960 })).toThrow(/PPQ/)
  expect(midi.tracks[0].events[0].tick).toBe(tick + 3)
})

it('rejects invalid weights, lengths, missing sources and incompatible generator targets', () => {
  for (const sequence of [
    { patterns: ['missing'] },
    { patterns: [] },
    { patterns: ['a'], weights: [0] },
    { patterns: ['a', 'b'], weights: [1] },
    { patterns: ['a'], changeEvery: 3 },
    { patterns: ['a'], fillEvery: 4 },
    { patterns: ['a'], fill: 'b', fillEvery: 3 },
  ])
    expect(() => layer(sequence)).toThrow()
  expect(
    () =>
      new ProjectDocument({
        version: 1,
        project: { midi: 'test.mid' },
        track: { a: { audio: 'a.wav' } },
        pattern: { a: { track: 0, bars: 1 } },
        generator: { a: { patterns: ['a'] } },
      }),
  ).toThrow(/generator.a/)
})

it('ignores a previous held note and retains the actual release at the exclusive boundary', () => {
  const midi = new MidiFile({
    ppq: 100,
    tracks: [
      new MidiTrack([
        { type: 'noteOn', channel: 1, noteNumber: 36, velocity: 100, tick: 399 },
        { type: 'noteOn', channel: 1, noteNumber: 36, velocity: 105, tick: 401 },
        { type: 'noteOff', channel: 1, noteNumber: 36, velocity: 10, tick: 402 },
        { type: 'noteOff', channel: 1, noteNumber: 36, velocity: 80, tick: 800 },
      ]),
    ],
  })
  const clip = extractPattern({ midi, pattern: { track: 0, startBar: 2, bars: 1 } })
  expect(clip.events.map((item) => item.event.tick)).toEqual([1, 400])
  expect(clip.events[1].event).toMatchObject({ velocity: 80 })
})

it('shuffles linked layers without replacement, including seeks and round transitions', () => {
  const keys = ['a', 'b', 'fill']
  const order = (track: string, patterns: string[], seed = 33) =>
    new Generator({ bank, track, seed, sequence: { patterns, shuffle: 'band' } })
  const drums = order('drums', keys)
  const bass = order('bass', ['b', 'fill', 'a'])
  const choices = Array.from({ length: 300 }, (_, i) => drums.pick({ bar: 2 * i + 1 }))
  for (let i = 0; i < choices.length; i += 3) expect(new Set(choices.slice(i, i + 3)).size).toBe(3)
  for (let i = choices.length - 1; i >= 0; i--) {
    if (i > 0) expect(choices[i]).not.toBe(choices[i - 1])
    expect(drums.pick({ bar: 2 * i + 2 })).toBe(choices[i])
    expect(bass.pick({ bar: 2 * i + 1 })).toBe(keys[(keys.indexOf(choices[i]) + 1) % 3])
  }
  const other = order('drums', keys, 34)
  expect(choices.some((id, i) => other.pick({ bar: 2 * i + 1 }) !== id)).toBe(true)
  expect(() => layer({ patterns: keys, shuffle: 'band', weights: [1, 1, 1] })).toThrow(/shuffle/)
})

it('rejects mismatched sequence lengths in a shared shuffle group', () => {
  const track = { midi: 0, instrument: 'kit.sfz' }
  expect(
    () =>
      new ProjectDocument({
        version: 1,
        project: { midi: 'a.mid' },
        track: { a: track, b: track },
        pattern: { x: { track: 0, bars: 1 }, y: { track: 0, bars: 1 } },
        generator: { a: { patterns: ['x', 'y'], shuffle: 'band' }, b: { patterns: ['x'], shuffle: 'band' } },
      }),
  ).toThrow(/generator.b.shuffle/)
})

it('coordinates different layer banks and returns to the seeded shuffle after an override', () => {
  const opts = { patterns: ['a', 'b'], shuffle: 'band' }
  const normal = layer(opts),
    low = layer(opts),
    high = layer({ ...opts, patterns: ['b', 'a'], minIntensity: 0.6 })
  for (const g of [low, high])
    g.schedule({
      cues: [
        { bar: 3, group: 'band', section: 1, intensity: 0.4 },
        { bar: 5, group: 'band', section: 2, intensity: 0.6 },
        { bar: 7, group: 'band', section: 'auto', intensity: 1 },
      ],
    })
  expect(low.pick({ bar: 4 })).toBe('a')
  expect(high.active({ bar: 4 })).toBe(false)
  expect(high.active({ bar: 5 })).toBe(true)
  expect(high.pick({ bar: 5 })).toBe('a')
  expect(low.pick({ bar: 5 })).toBe('b')
  for (const bar of [13, 7, 9, 1, 11]) expect(low.pick({ bar })).toBe(normal.pick({ bar }))
  expect(() => layer({ ...opts, minIntensity: 2 })).toThrow(/minIntensity/)
  expect(() => layer({ patterns: ['a'], minIntensity: 0.2 })).toThrow(/minIntensity/)
})
