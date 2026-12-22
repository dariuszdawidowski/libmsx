import { MusicEngine } from 'libmsx'

const [, , file, output] = process.argv
if (!file || !output) {
    throw Error('Usage: node examples/render.mjs project.toml mix.wav')
}
const engine = new MusicEngine({ sampleRate: 44100, polyphony: 128 })
try {
    const song = await engine.load({ file })
    await song.render({ file: output, bitDepth: 24 })
    console.log('Rendered', song.title ?? file, 'to', output)
} finally {
    await engine.dispose()
}
