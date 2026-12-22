import { AudioSample } from './wav.js'
import { resources, type ResourceProvider } from './resources.js'
export { AudioSample }

interface Entry {
  promise: Promise<AudioSample>
  sample?: AudioSample
  refs: number
}

/** Shared decoded PCM cache keyed by resolved paths with coalesced in-flight reads. */
export class SampleManager {
  private entries = new Map<string, Entry>()
  private provider: Promise<ResourceProvider>
  private closed = false

  /** Selects the resource provider without loading any samples. */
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
    // Publish the pending decode before another request can start one for the same path.
    this.entries.set(key, entry)
    entry.promise.then(
      (sample) => (entry.sample = sample),
      () => {
        if (this.entries.get(key) === entry) {
          if (previous?.sample) {
            // Pins may have changed while the replacement was loading.
            previous.refs = entry.refs
            this.entries.set(key, previous)
          } else this.entries.delete(key)
        }
      },
    )
    return entry
  }

  /** Returns shared PCM without pinning it. Concurrent requests reuse one decode. */
  async load({ file }: { file: string }) {
    return (await this.entry(file)).promise
  }

  /** Replaces cached PCM on success. Existing sample references still point to the earlier data. */
  async reload({ file }: { file: string }) {
    return (await this.entry(file, true)).promise
  }

  /** Loads a batch without pinning it and returns samples in request order. */
  async preload({ files }: { files: string[] }) {
    return Promise.all(files.map((file) => this.load({ file })))
  }

  /** Pins a sample until a matching release. Failed loads undo the reference increment. */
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

  /** Drops one pin without immediately evicting decoded data. */
  async release({ file }: { file: string }) {
    const entry = this.entries.get((await this.provider).resolve(file))
    if (entry?.refs) entry.refs--
  }

  /** Evicts decoded entries with no outstanding pins. */
  releaseUnused() {
    for (const [key, e] of this.entries) if (e.sample && !e.refs) this.entries.delete(key)
  }

  /** Counts cache entries and decoded PCM bytes, excluding object overhead and external references. */
  stats() {
    let decodedBytes = 0,
      cachedSamples = 0,
      referencedSamples = 0
    for (const e of this.entries.values())
      if (e.sample) {
        cachedSamples++
        if (e.refs) referencedSamples++
        decodedBytes += e.sample.frameCount * e.sample.channels.length * 4
      }
    return {
      cachedSamples,
      loadingSamples: this.entries.size - cachedSamples,
      referencedSamples,
      decodedBytes,
    }
  }

  /** Clears the cache and rejects future loads. Existing sample references remain usable. */
  dispose() {
    this.closed = true
    this.entries.clear()
  }
}
