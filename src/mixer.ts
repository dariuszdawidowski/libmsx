import type { MixerSettings, ProjectData } from './project.js'

export class Strip {
    readonly left: Float32Array
    readonly right: Float32Array
    readonly meter = { peakLeft: 0, peakRight: 0, rmsLeft: 0, rmsRight: 0 }
    readonly gainLeft: number
    readonly gainRight: number
    constructor(
        readonly settings: MixerSettings,
        size: number,
        readonly output?: Strip,
    ) {
        this.left = new Float32Array(size)
        this.right = new Float32Array(size)
        const gain = settings.mute ? 0 : 10 ** ((settings.gain ?? 0) / 20)
        const pan = settings.pan ?? 0
        this.gainLeft = gain * (1 - Math.max(0, pan))
        this.gainRight = gain * (1 + Math.min(0, pan))
    }
    clear(n: number) {
        this.left.fill(0, 0, n)
        this.right.fill(0, 0, n)
    }
    flush(n: number, left: Float32Array, right: Float32Array) {
        let pl = 0,
            pr = 0,
            sl = 0,
            sr = 0
        for (let i = 0; i < n; i++) {
            const l = this.left[i] * this.gainLeft,
                r = this.right[i] * this.gainRight
            left[i] += l
            right[i] += r
            pl = Math.max(pl, Math.abs(l))
            pr = Math.max(pr, Math.abs(r))
            sl += l * l
            sr += r * r
        }
        this.meter.peakLeft = pl
        this.meter.peakRight = pr
        this.meter.rmsLeft = Math.sqrt(sl / n)
        this.meter.rmsRight = Math.sqrt(sr / n)
    }
}

// Project validation rejects cycles before the routing graph is compiled.
export class Mixer {
    readonly strips = new Map<string, Strip>()
    private order: Strip[]
    constructor(data: ProjectData, size: number, selection?: string[]) {
        const master = new Strip(data.master ?? {}, size)
        this.strips.set('master', master)
        const buses = data.bus ?? {}
        for (const id of Object.keys(buses)) {
            const path: string[] = []
            let name: string | undefined = id
            while (name && !this.strips.has(name)) {
                path.push(name)
                name = buses[name].bus
            }
            let parent = this.strips.get(name ?? 'master')!
            while (path.length) {
                const child = path.pop()!
                parent = new Strip(buses[child], size, parent)
                this.strips.set(child, parent)
            }
        }
        const solo = [
            ...Object.values(data.track),
            ...Object.values(buses),
        ].some((t) => t.solo)
        for (const [id, t] of Object.entries(data.track)) {
            const output = this.strips.get(t.bus ?? 'master')!
            let allowed = !solo || !!t.solo
            let muted = !!t.mute
            for (
                let node: Strip | undefined = output;
                node;
                node = node.output
            ) {
                allowed ||= !!node.settings.solo
                muted ||= !!node.settings.mute
            }
            if (selection && !selection.includes(id)) allowed = false
            this.strips.set(
                id,
                new Strip({ ...t, mute: muted || !allowed }, size, output),
            )
        }
        this.order = [...this.strips.values()].reverse()
    }
    clear(n: number) {
        for (const strip of this.order) strip.clear(n)
    }
    finish(left: Float32Array, right: Float32Array, n: number) {
        left.fill(0, 0, n)
        right.fill(0, 0, n)
        for (const strip of this.order)
            strip.flush(
                n,
                strip.output?.left ?? left,
                strip.output?.right ?? right,
            )
    }
}
