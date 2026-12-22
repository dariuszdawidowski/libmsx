import type { ResourceProvider } from './resources.js'

// Resolve built-ins only when loading this adapter, keeping browser bundles portable.
const { readFile, writeFile, stat } =
    process.getBuiltinModule('node:fs/promises')
const { resolve, dirname, relative, sep } =
    process.getBuiltinModule('node:path')
export class NodeProvider implements ResourceProvider {
    resolve(file: string, base?: string) {
        return base ? resolve(dirname(base), file) : resolve(file)
    }
    relative(file: string, base: string) {
        return relative(dirname(base), file).split(sep).join('/')
    }
    async read(file: string) {
        return new Uint8Array(await readFile(file))
    }
    async write(file: string, data: Uint8Array) {
        await writeFile(file, data)
    }
    async exists(file: string) {
        try {
            return (await stat(file)).isFile()
        } catch {
            return false
        }
    }
}
