export interface ResourceProvider {
    resolve(file: string, base?: string): string
    relative?(file: string, base: string): string
    read(file: string): Promise<Uint8Array>
    write(file: string, data: Uint8Array): Promise<void>
    exists(file: string): Promise<boolean>
}
export type FileOptions = { file: string; provider?: ResourceProvider }
export async function resources(
    provider?: ResourceProvider,
): Promise<ResourceProvider> {
    if (provider) return provider
    if (
        typeof process !== 'undefined' &&
        process.versions?.node &&
        !('document' in globalThis)
    ) {
        return new (await import('./node.js')).NodeProvider()
    }
    return new (await import('./web.js')).WebProvider()
}
export class MemoryProvider implements ResourceProvider {
    private files = new Map<string, Uint8Array>()
    resolve(file: string, base = 'memory:///') {
        return new URL(file, new URL(base, 'memory:///')).href
    }
    async exists(file: string) {
        return this.files.has(this.resolve(file))
    }
    async read(file: string) {
        const data = this.files.get(this.resolve(file))
        if (!data) throw Error(file + ': file not found')
        return data.slice()
    }
    async write(file: string, data: Uint8Array) {
        this.files.set(this.resolve(file), data.slice())
    }
}
export async function read<T>(
    options: FileOptions,
    parse: (bytes: Uint8Array) => T,
) {
    const { file } = options
    try {
        return parse(await (await resources(options.provider)).read(file))
    } catch (error) {
        throw Error(file + ': ' + String(error), { cause: error })
    }
}
export async function write(
    { file, provider }: FileOptions,
    data: string | Uint8Array,
) {
    await (
        await resources(provider)
    ).write(
        file,
        typeof data === 'string' ? new TextEncoder().encode(data) : data,
    )
}
