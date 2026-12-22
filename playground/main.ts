const form = document.querySelector('form')!,
    output = document.querySelector('pre')!
const render = document.querySelector<HTMLButtonElement>('#render')!,
    player = document.querySelector('audio')!,
    download = document.querySelector('a')!
const statusLine = document.querySelector('p')!
let worker: Worker | undefined
function reset() {
    worker?.terminate()
    if (download.href) URL.revokeObjectURL(download.href)
    player.pause()
    player.removeAttribute('src')
    player.load()
    player.hidden = download.hidden = render.hidden = true
    statusLine.textContent = ''
}
form.onsubmit = (event) => {
    event.preventDefault()
    reset()
    const file = new URL(form.querySelector('input')!.value, location.href).href
    output.textContent = 'Reading project…'
    worker = new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
    })
    worker.onerror = (event) => {
        statusLine.textContent = event.message
        render.hidden = true
    }
    worker.onmessage = ({ data }) => {
        if (data.status) output.textContent = data.status
        if (data.error) statusLine.textContent = data.error
        if (data.report) {
            output.textContent = data.report
            render.hidden = false
        }
        if (data.audio) {
            player.src = download.href = URL.createObjectURL(data.audio)
            player.hidden = download.hidden = false
            statusLine.textContent =
                data.frames.toLocaleString('en') +
                ' frames · 44.1 kHz · 24-bit stereo'
            worker?.terminate()
        }
    }
    worker.postMessage({ file })
}
render.onclick = () => {
    render.hidden = true
    statusLine.textContent = 'Rendering stereo WAV…'
    worker?.postMessage({})
}
