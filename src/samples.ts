import { AudioSample } from './wav.js'
import { resources, type ResourceProvider } from './resources.js'
export { AudioSample }
interface Entry {
    promise: Promise<AudioSample>
    sample?: AudioSample
    refs: number
}
export class SampleManager {
    private entries = new Map<string, Entry>()
    private provider: Promise<ResourceProvider>
    private closed = false
    constructor({ provider }: { provider?: ResourceProvider } = {}) {
        this.provider = resources(provider)
    }
    private async entry(file: string, reload = false) {
        const provider = await this.provider
        if (this.closed) throw Error('SampleManager disposed')
        const key = provider.resolve(file),
            previous = this.entries.get(key)
        if (previous && (!reload || !previous.sample)) return previous
        const entry: Entry = {
            refs: previous?.refs ?? 0,
            promise: AudioSample.load({ file: key, provider }),
        }
        this.entries.set(key, entry)
        entry.promise.then(
            (sample) => (entry.sample = sample),
            () => {
                if (this.entries.get(key) === entry) {
                    if (previous?.sample) {
                        previous.refs = entry.refs
                        this.entries.set(key, previous)
                    } else this.entries.delete(key)
                }
            },
        )
        return entry
    }
    async load({ file }: { file: string }) {
        return (await this.entry(file)).promise
    }
    async reload({ file }: { file: string }) {
        return (await this.entry(file, true)).promise
    }
    async preload({ files }: { files: string[] }) {
        return Promise.all(files.map((file) => this.load({ file })))
    }
    async retain({ file }: { file: string }) {
        const entry = await this.entry(file)
        entry.refs++
        try {
            return await entry.promise
        } catch (error) {
            entry.refs--
            throw error
        }
    }
    async release({ file }: { file: string }) {
        const entry = this.entries.get((await this.provider).resolve(file))
        if (entry?.refs) entry.refs--
    }
    releaseUnused() {
        for (const [key, e] of this.entries)
            if (e.sample && !e.refs) this.entries.delete(key)
    }
    stats() {
        let decodedBytes = 0,
            cachedSamples = 0,
            referencedSamples = 0
        for (const e of this.entries.values())
            if (e.sample) {
                cachedSamples++
                if (e.refs) referencedSamples++
                decodedBytes +=
                    e.sample.frameCount * e.sample.channels.length * 4
            }
        return {
            cachedSamples,
            loadingSamples: this.entries.size - cachedSamples,
            referencedSamples,
            decodedBytes,
        }
    }
    dispose() {
        this.closed = true
        this.entries.clear()
    }
}
