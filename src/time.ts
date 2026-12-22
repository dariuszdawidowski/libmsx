import type { Event } from './midi.js'
export type TimePosition =
    | { ticks: number }
    | { seconds: number }
    | { milliseconds: number }
    | { frames: number; sampleRate: number }
    | { bar: number; beat?: number; tick?: number }
export function integer(
    value: number,
    label: string,
    min = 0,
    max = Number.MAX_SAFE_INTEGER,
) {
    if (!Number.isSafeInteger(value) || value < min || value > max)
        throw RangeError(label + ' must be an integer in ' + min + '..' + max)
    return value
}
export class TempoMap {
    private tempo = [{ tick: 0, us: 500000, total: 0n }]
    private meter = [{ tick: 0, bar: 1, beats: 4, unit: 1 }]
    constructor(
        readonly ppq: number,
        events: Event[] = [],
    ) {
        integer(ppq, 'ppq', 1, 32767)
        this.meter[0].unit = ppq
        for (const e of [...events].sort((a, b) => a.tick - b.tick)) {
            const tick = integer(e.tick, 'tick')
            if (e.type === 'setTempo') {
                const prev = this.tempo.at(-1)!
                this.tempo.push({
                    tick,
                    us: integer(e.microsecondsPerBeat, 'tempo', 1, 0xffffff),
                    total:
                        prev.total + BigInt(tick - prev.tick) * BigInt(prev.us),
                })
            } else if (e.type === 'timeSignature') {
                const prev = this.meter.at(-1)!
                this.meter.push({
                    tick,
                    bar:
                        prev.bar +
                        Math.ceil(
                            (tick - prev.tick) / (prev.beats * prev.unit),
                        ),
                    beats: integer(e.numerator, 'numerator', 1, 255),
                    unit: (4 * ppq) / integer(e.denominator, 'denominator', 1),
                })
            }
        }
    }
    time(position: TimePosition, { sampleRate = 44100 } = {}) {
        integer(sampleRate, 'sampleRate', 1)
        let ticks: number
        if ('ticks' in position) ticks = position.ticks
        else if ('bar' in position) {
            const bar = integer(position.bar, 'bar', 1),
                m = this.meter.filter((s) => s.bar <= bar).at(-1)!
            const beat = integer(position.beat ?? 1, 'beat', 1, m.beats),
                tick = integer(position.tick ?? 0, 'tick')
            if (tick >= m.unit) throw RangeError('Tick outside beat')
            ticks =
                m.tick + ((bar - m.bar) * m.beats + beat - 1) * m.unit + tick
            if (this.meter.some((s) => s.bar > bar && s.tick <= ticks))
                throw RangeError('Position outside partial bar')
        } else {
            const seconds =
                'seconds' in position
                    ? position.seconds
                    : 'milliseconds' in position
                      ? position.milliseconds / 1000
                      : integer(position.frames, 'frames') /
                        integer(position.sampleRate, 'sampleRate', 1)
            if (!Number.isFinite(seconds) || seconds < 0)
                throw RangeError('Invalid time')
            const total = seconds * this.ppq * 1e6
            const t = this.tempo.filter((s) => Number(s.total) <= total).at(-1)!
            ticks = t.tick + Math.round((total - Number(t.total)) / t.us)
        }
        integer(ticks, 'ticks')
        const t = this.tempo.filter((s) => s.tick <= ticks).at(-1)!,
            m = this.meter.filter((s) => s.tick <= ticks).at(-1)!
        // Accumulate tick-microseconds exactly and round once at the output boundary.
        const total = t.total + BigInt(ticks - t.tick) * BigInt(t.us),
            den = BigInt(this.ppq) * 1000000n
        const frames = integer(
            Number((total * BigInt(sampleRate) + den / 2n) / den),
            'frames',
        )
        const seconds = Number(total) / Number(den),
            beats = Math.floor((ticks - m.tick) / m.unit)
        return {
            ticks,
            seconds,
            milliseconds: seconds * 1000,
            frames,
            sampleRate,
            bpm: 6e7 / t.us,
            bar: m.bar + Math.floor(beats / m.beats),
            beat: 1 + (beats % m.beats),
            tick: (ticks - m.tick) % m.unit,
        }
    }
}
