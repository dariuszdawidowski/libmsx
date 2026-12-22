import type { Event, Note } from './midi.js'
import { integer } from './time.js'

/** Select matched notes by onset in [start, end), pitch and zero-based channel. */
export interface Selection {
  start?: { ticks: number }
  end?: { ticks: number }
  note?: number
  channel?: number
}

/** A repeating sequence of mean onset deviations in fractions of a grid step. */
export interface Groove {
  offsets: readonly number[]
}

/** Pair by channel and pitch, keeping references so edits preserve unrelated events and release data. */
export function pairs(events: Event[]) {
  type Pair = { note: Note; on: Event; off?: Event }
  const pending = new Map<number, Pair[]>()
  const result: Pair[] = []
  for (const e of events) {
    if (e.type !== 'noteOn' && e.type !== 'noteOff') continue
    const { channel, noteNumber: note, velocity, tick } = e
    const key = channel * 128 + note
    const queue = pending.get(key) ?? []
    if (e.type === 'noteOn' && velocity) {
      const pair = { on: e, note: { note, channel, velocity, startTick: tick, durationTicks: 0, releaseVelocity: 0 } }
      queue.push(pair)
      result.push(pair)
      pending.set(key, queue)
    } else {
      const pair = queue.shift()
      if (pair) {
        pair.off = e
        pair.note.durationTicks = tick - pair.note.startTick
        pair.note.releaseVelocity = velocity
      }
    }
  }
  return result.filter((pair): pair is Pair & { off: Event } => !!pair.off)
}

/** Validate the selection even when the track is empty. */
export function select(events: Event[], range: Selection = {}) {
  const start = integer(range.start?.ticks ?? 0, 'start')
  const end = integer(range.end?.ticks ?? Number.MAX_SAFE_INTEGER, 'end', start)
  if (range.channel !== undefined) integer(range.channel, 'channel', 0, 15)
  if (range.note !== undefined) integer(range.note, 'note', 0, 127)
  return pairs(events).filter(
    ({ note: n }) =>
      n.startTick >= start &&
      n.startTick < end &&
      (range.note === undefined || n.note === range.note) &&
      (range.channel === undefined || n.channel === range.channel),
  )
}

/** Stable sorting keeps simultaneous events in their original order with the terminator last. */
export function order(events: Event[]) {
  let end = 0
  for (const e of events) end = Math.max(end, e.tick)
  for (const e of events) if (e.type === 'endOfTrack') e.tick = end
  events.sort((a, b) => a.tick - b.tick || Number(a.type === 'endOfTrack') - Number(b.type === 'endOfTrack'))
}

/** Commit only after validation. Reject edits that would silently exchange FIFO note releases. */
export function edit(events: Event[], range: Selection | undefined, change: (note: Note) => Note | null) {
  const chosen = select(events, range)
  if (!chosen.length) return 0
  const replacements = new Map<Event, Event | null>()
  for (const { on, off, note } of chosen) {
    const n = change(note)
    if (!n) {
      replacements.set(on, null)
      replacements.set(off, null)
      continue
    }
    const noteNumber = integer(n.note, 'note', 0, 127)
    const channel = integer(n.channel, 'channel', 0, 15)
    const tick = integer(n.startTick, 'start')
    const end = integer(tick + integer(n.durationTicks, 'duration'), 'end')
    const velocity = integer(n.velocity, 'velocity', 1, 127)
    const release = integer(n.releaseVelocity, 'releaseVelocity', 0, 127)
    if (on.type !== 'noteOn' || (off.type !== 'noteOff' && off.type !== 'noteOn')) throw Error('Invalid pair')
    replacements.set(on, { ...on, noteNumber, channel, tick, velocity })
    const tail = { ...off, noteNumber, channel, tick: end, velocity: release }
    // A nonzero release velocity cannot be encoded as Note On with velocity zero.
    if (release) delete tail.byte9
    replacements.set(off, release ? { ...tail, type: 'noteOff' } : tail)
  }
  const next: Event[] = []
  for (const e of events) {
    const value = replacements.has(e) ? replacements.get(e) : e
    if (value) next.push(value.type === 'endOfTrack' ? { ...value } : value)
  }
  order(next)
  const links = new Map(pairs(next).map(({ on, off }) => [on, off]))
  for (const { on, off } of pairs(events)) {
    if (replacements.get(on) === null) continue
    if (links.get(replacements.get(on) ?? on) !== (replacements.get(off) ?? off))
      throw RangeError('Edit would change MIDI note pairing')
  }
  events.length = 0
  for (const event of next) events.push(event)
  return chosen.length
}

/** Validate a normalized amount without silently clamping invalid controls. */
export function amount(value: number, min = 0, max = 1) {
  if (!Number.isFinite(value) || value < min || value > max) throw RangeError('Invalid amount ' + value)
  return value
}
