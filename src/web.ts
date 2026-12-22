import type { ResourceProvider } from './resources.js'

/** Read-only URL provider using fetch in a browser or worker. */
export class WebProvider implements ResourceProvider {
  /** Uses the current location as the base URL when available. */
  constructor(private base = (globalThis as { location?: { href: string } }).location?.href) {}

  /** Resolves a URL against an explicit document or the provider base. */
  resolve(file: string, base = this.base) {
    return new URL(file, base).href
  }

  /** Downloads the complete response and rejects unsuccessful HTTP statuses. */
  async read(file: string) {
    const response = await fetch(this.resolve(file))
    if (!response.ok) throw Error(file + ': HTTP ' + response.status)
    return new Uint8Array(await response.arrayBuffer())
  }

  /** Checks with HEAD and falls back to GET when the server rejects HEAD. */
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

  /** Always rejects because the browser provider is read-only. */
  async write(file: string) {
    throw Error(file + ': read-only web provider. Use encode() or stringify() for export.')
  }
}
