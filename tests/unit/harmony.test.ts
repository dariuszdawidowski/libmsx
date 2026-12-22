import { expect, it } from 'vitest'
import {
  Generator,
  MidiFile,
  MidiTrack,
  ProjectDocument,
  extractPattern,
  pitches,
  compileHarmony,
} from '../../src/index.js'

it('resolves scale degrees, accidentals and looping extended chords', () => {
  expect(pitches({ harmony: { root: 'D', scale: 'dorian' }, low: 60, high: 71 })).toEqual([60, 62, 64, 65, 67, 69, 71])
  expect(
    pitches({ harmony: { root: 'C', scale: 'minor', chords: ['Cm9', 'Fm7'] }, bar: 3, low: 60, high: 71 }),
  ).toEqual([60, 62, 63, 67, 70])
  expect(pitches({ harmony: { chords: ['Bb7b9'] }, low: 60, high: 71 })).toEqual([62, 65, 68, 70, 71])
  expect(compileHarmony({ chords: ['Gbmaj7'] }).masks).toEqual(compileHarmony({ chords: ['F#maj7'] }).masks)
  expect(() => compileHarmony({ root: 'C', scale: 'major', chords: ['Dm', 'Ab'] })).toThrow(/chords\[1\]/)
  expect(() => compileHarmony({ chords: ['Cwat'] })).toThrow(/chords/)
})

it('validates synchronized progression compatibility and round trips TOML', () => {
  const data = {
    version: 1 as const,
    project: { midi: 'a.mid' },
    track: { a: { instrument: 'a.sfz', midi: 0 }, b: { instrument: 'b.sfz', midi: 1 } },
    harmony: { one: { chords: ['C'] }, two: { chords: ['C', 'C'] } },
    pattern: { a: { bars: 2, track: 0, harmony: 'one' }, b: { bars: 2, track: 1, harmony: 'two' } },
    generator: { a: { shuffle: 'band', patterns: ['a'] }, b: { shuffle: 'band', patterns: ['b'] } },
  }
  const doc = new ProjectDocument(data)
  expect(ProjectDocument.parse({ text: doc.stringify() }).data).toEqual(doc.data)
  data.harmony.two.chords[1] = 'Dm'
  expect(() => new ProjectDocument(data, 'x.msx')).toThrow(/x.msx: generator.b.*bar 2/)
  data.harmony.two.chords.push('G')
  expect(() => new ProjectDocument(data)).toThrow(/divide/)
  data.pattern.b.harmony = 'missing'
  expect(() => new ProjectDocument(data)).toThrow(/unknown harmony/)
})

it('uses the attack bar for new pitches and keeps the original ticks and protected passing tones', () => {
  const track = new MidiTrack()
  for (const ticks of [11, 211, 411, 611])
    track.add({ note: 61, velocity: ticks === 211 ? 120 : 75, start: { ticks }, duration: { ticks: 25 } })
  const midi = new MidiFile({ ppq: 100, tracks: [track] })
  const bank = { a: extractPattern({ midi, pattern: { track: 0, bars: 2 }, harmony: { chords: ['C', 'Dm'] } }) }
  for (let seed = 0; seed < 32; seed++) {
    const g = new Generator({
      bank,
      track: 'lead',
      seed,
      sequence: { patterns: ['a'], variation: { melody: 1, protect: 100, octave: 1, low: 55, high: 69 } },
    })
    const part = g.perform({ bank, bar: 4, ppq: 100 })
    expect(part.chord).toBe('Dm')
    const notes = new MidiTrack(part.events).notes
    expect(notes.map((n) => n.startTick)).toEqual([11, 211, 411, 611])
    expect(notes[1].note).toBe(61)
    for (const i of [0, 2, 3]) {
      expect(i === 0 ? [0, 4, 7] : [2, 5, 9]).toContain(notes[i].note % 12)
      expect(notes[i].note).toBeGreaterThanOrEqual(55)
      expect(notes[i].note).toBeLessThanOrEqual(69)
    }
  }
})
