import type { ResourceProvider } from './resources.js'

// Resolve built-ins only when loading this adapter, keeping browser bundles portable.
const { readFile, writeFile, stat, mkdir } = process.getBuiltinModule('node:fs/promises')
const { resolve, dirname, relative, sep } = process.getBuiltinModule('node:path')

/** Filesystem adapter for Node.js. Relative entry points use the process working directory. */
export class NodeProvider implements ResourceProvider {
  /** Resolves a path against the directory containing the referring file. */
  resolve(file: string, base?: string) {
    return base ? resolve(dirname(base), file) : resolve(file)
  }

  /** Computes a document-relative path with portable forward slashes. */
  relative(file: string, base: string) {
    return relative(dirname(base), file).split(sep).join('/')
  }

  /** Loads the entire file into a byte array. */
  async read(file: string) {
    return new Uint8Array(await readFile(file))
  }

  /** Ensure an output directory exists before exporting a set of stems. */
  async mkdir(directory: string) {
    await mkdir(directory, { recursive: true })
  }

  /** Creates or overwrites a file in an existing directory. */
  async write(file: string, data: Uint8Array) {
    await writeFile(file, data)
  }

  /** Returns false for directories and failed file metadata queries. */
  async exists(file: string) {
    try {
      return (await stat(file)).isFile()
    } catch {
      return false
    }
  }
}
