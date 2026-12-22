import type { ResourceProvider } from './resources.js'
export class WebProvider implements ResourceProvider {
    constructor(
        private base = (globalThis as { location?: { href: string } }).location
            ?.href,
    ) {}
    resolve(file: string, base = this.base) {
        return new URL(file, base).href
    }
    async read(file: string) {
        const response = await fetch(this.resolve(file))
        if (!response.ok) throw Error(file + ': HTTP ' + response.status)
        return new Uint8Array(await response.arrayBuffer())
    }
    async exists(file: string) {
        const url = this.resolve(file)
        const result = await fetch(url, { method: 'HEAD' })
        if (result.status === 405 || result.status === 501) {
            const response = await fetch(url)
            await response.body?.cancel()
            return response.ok
        }
        return result.ok
    }
    async write(file: string) {
        throw Error(
            file +
                ': read-only web provider. Use encode() or stringify() for export.',
        )
    }
}
