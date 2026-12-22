/** Maps document references to stable resource keys and provides asynchronous byte access. */
export interface ResourceProvider {
  /** Resolves a reference using the file that contains it as the base. */
  resolve(file: string, base?: string): string

  /** Rewrites a resolved resource key relative to a new document when supported. */
  relative?(file: string, base: string): string

  /** Reads the complete resource or rejects when unavailable. */
  read(file: string): Promise<Uint8Array>

  /** Writes bytes to the destination. Read-only providers reject this operation. */
  write(file: string, data: Uint8Array): Promise<void>

  /** Create missing output directories on hierarchical writable storage. */
  mkdir?(directory: string): Promise<void>

  /** Checks availability without requiring full decoding. */
  exists(file: string): Promise<boolean>
}

/** A resource reference with an optional provider override. */
export type FileOptions = { file: string; provider?: ResourceProvider }

/** Uses the supplied provider or lazily loads the Node or browser adapter. */
export async function resources(provider?: ResourceProvider): Promise<ResourceProvider> {
  if (provider) return provider
  if (typeof process !== 'undefined' && process.versions?.node && !('document' in globalThis)) {
    return new (await import('./node.js')).NodeProvider()
  }
  return new (await import('./web.js')).WebProvider()
}

/** In-memory file store with URL-based keys and defensive copies on reads and writes. */
export class MemoryProvider implements ResourceProvider {
  private files = new Map<string, Uint8Array>()

  /** Normalizes paths against a referring memory URL or the virtual root. */
  resolve(file: string, base = 'memory:///') {
    return new URL(file, new URL(base, 'memory:///')).href
  }

  /** Checks whether the normalized key has been written. */
  async exists(file: string) {
    return this.files.has(this.resolve(file))
  }

  /** Returns a copy so callers cannot mutate the stored resource. */
  async read(file: string) {
    const data = this.files.get(this.resolve(file))
    if (!data) throw Error(file + ': file not found')
    return data.slice()
  }

  /** Stores a copy of the input bytes under the normalized key. */
  async write(file: string, data: Uint8Array) {
    this.files.set(this.resolve(file), data.slice())
  }
}

/** Reads and parses bytes, attaching the file name and original cause to errors. */
export async function read<T>(options: FileOptions, parse: (bytes: Uint8Array) => T) {
  const { file } = options
  try {
    return parse(await (await resources(options.provider)).read(file))
  } catch (error) {
    throw Error(file + ': ' + String(error), { cause: error })
  }
}

/** Encodes text as UTF-8 and forwards binary data unchanged to the provider. */
export async function write({ file, provider }: FileOptions, data: string | Uint8Array) {
  await (await resources(provider)).write(file, typeof data === 'string' ? new TextEncoder().encode(data) : data)
}
