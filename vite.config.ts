import { defineConfig } from 'vite'
export default defineConfig({
    build: {
        target: 'es2022',
        lib: {
            entry: Object.fromEntries(
                [
                    'index',
                    'effects',
                    'midi',
                    'sfz',
                    'samples',
                    'wav',
                    'project',
                    'resources',
                    'node',
                    'web',
                ].map((id) => [id, 'src/' + id + '.ts']),
            ),
            formats: ['es'],
            fileName: (_, id) => id + '.js',
        },
        rollupOptions: {
            external: [/^node:/, 'midi-file', 'wavefile', 'smol-toml'],
        },
    },
})
