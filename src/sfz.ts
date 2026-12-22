import { read, write, type FileOptions } from './resources.js'
export interface Opcode {
    name: string
    value: string
    line: number
}
export interface Header {
    name: string
    line: number
    opcodes: Opcode[]
}
export interface Region {
    sample: string
    line: number
    lokey: number
    hikey: number
    pitch_keycenter: number
    lovel: number
    hivel: number
    loop_mode: string
    values: Record<string, number>
    velocityCurve: Float32Array
}
export interface InstrumentDefinition {
    regions: Region[]
    keys: Region[][]
    warnings: string[]
}
function note(value: string) {
    const match = /^([a-g])([#b]?)(-?\d+)$/i.exec(value)
    if (!match) return Number(value)
    return (
        (Number(match[3]) + 1) * 12 +
        [9, 11, 0, 2, 4, 5, 7]['ABCDEFG'.indexOf(match[1].toUpperCase())] +
        (match[2] === '#' ? 1 : match[2] ? -1 : 0)
    )
}
const ranges: Record<string, number[]> = {
    key: [0, 127],
    lokey: [0, 127],
    hikey: [0, 127],
    pitch_keycenter: [0, 127],
    lovel: [0, 127],
    hivel: [0, 127],
    volume: [-144, 24],
    pan: [-100, 100],
    tune: [-100, 100],
    transpose: [-127, 127],
    pitch_keytrack: [-1200, 1200],
    amp_veltrack: [-100, 100],
    ampeg_delay: [0, 100],
    ampeg_attack: [0, 100],
    ampeg_hold: [0, 100],
    ampeg_decay: [0, 100],
    ampeg_sustain: [0, 100],
    ampeg_release: [0, 100],
    offset: [0, 4294967295],
    end: [0, 4294967295],
    loop_start: [0, 4294967295],
    loop_end: [0, 4294967295],
    seq_length: [1, 100],
    seq_position: [1, 100],
    lorand: [0, 1],
    hirand: [0, 1],
    group: [0, 4294967295],
    off_by: [0, 4294967295],
}
function curve(values: Record<string, number>) {
    const result = new Float32Array(128)
    let prev = 0
    result[0] = values.amp_velcurve_0 ?? 0
    for (let i = 1; i <= 127; i++) {
        const y = values['amp_velcurve_' + i] ?? (i === 127 ? 1 : undefined)
        if (y === undefined) continue
        for (let j = prev + 1; j <= i; j++)
            result[j] =
                result[prev] + ((y - result[prev]) * (j - prev)) / (i - prev)
        prev = i
    }
    return result
}
export class SfzDocument {
    constructor(
        readonly headers: Header[],
        readonly file = '<sfz>',
    ) {}
    static load(options: FileOptions) {
        return read(options, (b) =>
            SfzDocument.parse({
                text: new TextDecoder().decode(b),
                file: options.file,
            }),
        )
    }
    static parse({ text, file }: { text: string; file?: string }) {
        const headers: Header[] = []
        let current: Header | undefined
        // Preserve newlines so diagnostics refer to the source even after block comments.
        const source = text.replace(/\/\*[\s\S]*?\*\//g, (s) =>
            s.replace(/[^\n]/g, ' '),
        )
        const token = /<([\w]+)>|(?:^|\s|(?<=>))([\w]+)\s*=\s*/g
        for (const [index, raw] of source.split(/\r?\n/).entries()) {
            const line = index + 1,
                s = raw.split('//')[0].trim()
            if (!s) continue
            const tokens = [...s.matchAll(token)]
            if (!tokens.length || tokens[0].index !== 0)
                throw Error(
                    (file ?? '<sfz>') +
                        ':' +
                        line +
                        ' unsupported syntax: ' +
                        s,
                )
            for (const [i, t] of tokens.entries()) {
                const value = s
                    .slice(t.index + t[0].length, tokens[i + 1]?.index)
                    .trim()
                if (t[1]) {
                    if (value)
                        throw Error(
                            'Unexpected text after header at line ' + line,
                        )
                    current = { name: t[1], line, opcodes: [] }
                    headers.push(current)
                } else {
                    if (!current || !value)
                        throw Error('Invalid ' + t[2] + ' at line ' + line)
                    current.opcodes.push({ name: t[2], value, line })
                }
            }
        }
        return new SfzDocument(headers, file)
    }
    stringify() {
        return (
            this.headers
                .map((h) =>
                    [
                        '<' + h.name + '>',
                        ...h.opcodes.map((op) => op.name + '=' + op.value),
                    ].join('\n'),
                )
                .join('\n') + '\n'
        )
    }
    save(options: FileOptions) {
        return write(options, this.stringify())
    }
    compile(): InstrumentDefinition {
        const regions: Region[] = [],
            warnings: string[] = [],
            keys = Array.from({ length: 128 }, (): Region[] => [])
        let global: Opcode[] = [],
            group: Opcode[] = [],
            path = ''
        const fail = (line: number, message: string) => {
            throw Error(this.file + ':' + line + ' ' + message)
        }
        for (const h of this.headers) {
            if (!['control', 'global', 'group', 'region'].includes(h.name))
                fail(h.line, 'Unsupported header ' + h.name)
            const ops = h.opcodes.filter((op) => {
                if (
                    Object.hasOwn(ranges, op.name) ||
                    ['sample', 'default_path', 'loop_mode'].includes(op.name) ||
                    /^amp_velcurve_\d+$/.test(op.name)
                )
                    return true
                warnings.push(
                    this.file +
                        ':' +
                        op.line +
                        ' unsupported opcode ' +
                        op.name,
                )
                return false
            })
            if (h.name === 'control') {
                for (const op of ops)
                    if (op.name === 'default_path') path = op.value
                continue
            }
            if (h.name === 'global') {
                global = ops
                group = []
                continue
            }
            if (h.name === 'group') {
                group = ops
                continue
            }
            const values: Record<string, number> = {
                lokey: 0,
                hikey: 127,
                pitch_keycenter: 60,
                lovel: 1,
                hivel: 127,
                seq_position: 1,
                seq_length: 1,
                lorand: 0,
                hirand: 1,
            }
            let sample = '',
                loop_mode = 'no_loop'
            for (const { name, value, line } of [...global, ...group, ...ops]) {
                if (name === 'sample') {
                    sample = value
                    continue
                }
                if (name === 'loop_mode') {
                    if (
                        ![
                            'no_loop',
                            'one_shot',
                            'loop_continuous',
                            'loop_sustain',
                        ].includes(value)
                    )
                        fail(line, 'Invalid loop_mode ' + value)
                    loop_mode = value
                    continue
                }
                if (name === 'default_path')
                    fail(line, 'default_path requires control')
                const isCurve = name.startsWith('amp_velcurve_')
                if (isCurve && Number(name.slice(13)) > 127)
                    fail(line, 'Invalid ' + name)
                const [min, max] = isCurve ? [0, 1] : ranges[name]
                const n = ['key', 'lokey', 'hikey', 'pitch_keycenter'].includes(
                    name,
                )
                    ? note(value)
                    : Number(value)
                const integral =
                    /^(key|lokey|hikey|pitch_keycenter|lovel|hivel|seq_.+|group|off_by|offset|end|loop_start|loop_end|transpose)$/.test(
                        name,
                    )
                if (
                    !Number.isFinite(n) ||
                    n < min ||
                    n > max ||
                    (integral && !Number.isInteger(n))
                )
                    fail(line, 'Invalid ' + name + '=' + value)
                if (name === 'key')
                    values.lokey = values.hikey = values.pitch_keycenter = n
                else values[name] = n
            }
            if (!sample) fail(h.line, 'Missing sample')
            sample = sample.replaceAll('\\', '/')
            if (path && !/^(\/|[a-z]:\/)/i.test(sample))
                sample =
                    path.replaceAll('\\', '/').replace(/\/$/, '') + '/' + sample
            const { lokey, hikey, pitch_keycenter, lovel, hivel } = values
            if (
                lokey > hikey ||
                lovel > hivel ||
                values.seq_position > values.seq_length ||
                values.lorand >= values.hirand ||
                values.loop_start > values.loop_end ||
                values.offset > values.end
            )
                fail(h.line, 'Invalid region range')
            const region = {
                line: h.line,
                sample,
                values,
                lokey,
                hikey,
                pitch_keycenter,
                lovel,
                hivel,
                loop_mode,
                velocityCurve: curve(values),
            }
            regions.push(region)
            for (let k = lokey; k <= hikey; k++) keys[k].push(region)
        }
        if (!regions.length) fail(1, 'No SFZ regions')
        return { regions, keys, warnings }
    }
}
