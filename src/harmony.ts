import { integer } from './time.js'

const scales = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
}
const chords = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  m7: [0, 3, 7, 10],
  m7b5: [0, 3, 6, 10],
  '9': [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  '7b9': [0, 4, 7, 10, 13],
}

/** A repeating chord per bar, a root and scale, or both. */
export interface Harmony {
  root?: string
  scale?: keyof typeof scales
  chords?: string[]
}

/** Pitch-class masks are plain data so they survive AudioWorklet transfer. */
export interface HarmonyPlan {
  masks: number[]
  chords?: string[]
}

function mask(symbol: string, intervals: Record<string, number[]>, path: string) {
  const match = typeof symbol === 'string' && /^([A-G])([#b]?)(.*)$/.exec(symbol)
  if (!match || !Object.hasOwn(intervals, match[3])) throw Error(path + ' invalid pitch or chord ' + symbol)
  const root = 'C D EF G A B'.indexOf(match[1]) + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0)
  return intervals[match[3]].reduce((bits, n) => bits | (1 << ((root + n + 12) % 12)), 0)
}

/** Compile and validate an optional scale and chord progression. Chords must fit any declared scale. */
export function compileHarmony(harmony: Harmony, path = 'harmony'): HarmonyPlan {
  const { root, scale, chords: progression } = harmony
  let allowed = 4095
  if (root !== undefined || scale !== undefined) {
    if (typeof scale !== 'string' || !Object.hasOwn(scales, scale)) throw Error(path + '.scale unsupported scale')
    if (typeof root !== 'string') throw Error(path + '.root required with scale')
    allowed = mask(root, { '': scales[scale] }, path + '.root')
  }
  if (progression === undefined) {
    if (!scale) throw Error(path + ' needs chords or a scale')
    return { masks: [allowed] }
  }
  if (!Array.isArray(progression) || !progression.length || progression.length > 1024)
    throw Error(path + '.chords expected 1..1024 symbols')
  const masks = progression.map((symbol, i) => {
    const key = path + '.chords[' + i + ']'
    const bits = mask(symbol, chords, key)
    if (bits & ~allowed) throw Error(key + ' ' + symbol + ' outside scale')
    return bits
  })
  return { masks, chords: progression.slice() }
}

/** Return all compatible MIDI pitches in an inclusive range at a one-based local bar. */
export function pitches({
  harmony,
  bar = 1,
  low = 0,
  high = 127,
}: {
  harmony: Harmony
  bar?: number
  low?: number
  high?: number
}) {
  const { masks } = compileHarmony(harmony)
  const bits = masks[(integer(bar, 'bar', 1) - 1) % masks.length]
  integer(low, 'low', 0, 127)
  integer(high, 'high', low, 127)
  const notes: number[] = []
  for (let n = low; n <= high; n++) if (bits & (1 << (n % 12))) notes.push(n)
  return notes
}
