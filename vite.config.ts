import { build, defineConfig } from 'vite'
export default defineConfig({
  optimizeDeps: { exclude: ['node-web-audio-api'] },
  // The worklet must be self-contained even when an npm consumer rebundles libmsx.
  plugins: [
    {
      name: 'libmsx-worklet',
      resolveId(id) {
        if (id === 'virtual:libmsx-worklet') return '\0' + id
      },
      async load(id) {
        if (id !== '\0virtual:libmsx-worklet') return
        const result = await build({
          configFile: false,
          logLevel: 'silent',
          build: {
            target: 'es2022',
            write: false,
            lib: { entry: 'src/audio-worklet.ts', formats: ['iife'], name: 'LibmsxWorklet' },
          },
        })
        const bundle = Array.isArray(result) ? result[0] : result
        if (!('output' in bundle)) throw Error('Expected worklet output')
        return 'export default ' + JSON.stringify(bundle.output[0].code)
      },
    },
  ],
  build: {
    target: 'es2022',
    lib: {
      entry: Object.fromEntries(
        ['index', 'generator', 'effects', 'midi', 'sfz', 'samples', 'wav', 'project', 'resources', 'node', 'web'].map(
          (id) => [id, 'src/' + id + '.ts'],
        ),
      ),
      formats: ['es'],
      fileName: (_, id) => id + '.js',
    },
    rollupOptions: {
      external: [/^node:/, 'midi-file', 'wavefile', 'smol-toml'],
    },
  },
})
