import { MusicEngine } from '../src/index.js'
const form = document.querySelector('form')!,
    output = document.querySelector('pre')!
form.onsubmit = async (event) => {
    event.preventDefault()
    const engine = new MusicEngine()
    const button = form.querySelector('button')!
    button.disabled = true
    try {
        output.textContent = 'Reading project…'
        const song = await engine.load({
            file: form.querySelector('input')!.value,
        })
        output.textContent = 'Decoding samples…'
        await song.preload()
        const stats = engine.samples.stats()
        output.textContent = [
            song.title,
            song.midi ? song.midi.ppq + ' PPQ' : 'Audio only',
            ...song.tracks.map(
                (id) =>
                    id +
                    ' · ' +
                    (song.instruments.get(id)?.regions.length ?? 'audio') +
                    (song.instruments.has(id) ? ' regions' : ''),
            ),
            stats.cachedSamples +
                ' WAV files · ' +
                (stats.decodedBytes / 1048576).toFixed(1) +
                ' MiB',
        ].join('\n')
    } catch (error) {
        output.textContent = String(error)
    } finally {
        await engine.dispose()
        button.disabled = false
    }
}
