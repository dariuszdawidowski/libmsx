import { MusicEngine, WavCodec, type Song } from '../src/index.js'
const engine = new MusicEngine()
let song: Song | undefined
self.onmessage = async ({
    data,
}: {
    data: { file?: string; effects?: boolean }
}) => {
    try {
        if (data.file) {
            song = await engine.load({ file: data.file })
            self.postMessage({ status: 'Decoding samples…' })
            await song.preload()
            const stats = engine.samples.stats()
            const report = [
                song.title,
                song.midi ? song.midi.ppq + ' PPQ' : 'Audio only',
                ...song.tracks.map((id) => {
                    const definition = song?.instruments.get(id)
                    return (
                        id +
                        ' · ' +
                        (definition
                            ? definition.regions.length + ' regions'
                            : 'audio')
                    )
                }),
                stats.cachedSamples +
                    ' WAV files · ' +
                    (stats.decodedBytes / 1048576).toFixed(1) +
                    ' MiB',
            ].join('\n')
            self.postMessage({ report })
        } else if (song) {
            const pcm = await song.renderToBuffer({ effects: data.effects })
            const bytes = WavCodec.encode({ sample: pcm, bitDepth: 24 })
            self.postMessage({
                audio: new Blob([Uint8Array.from(bytes)], {
                    type: 'audio/wav',
                }),
                frames: pcm.frameCount,
                effects: data.effects,
            })
        }
    } catch (error) {
        self.postMessage({ error: String(error) })
    }
}
