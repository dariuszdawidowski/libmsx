import { inspect, resetSession } from './session.js'
const form = document.querySelector('form')!,
  output = document.querySelector('pre')!
const render = document.querySelector<HTMLButtonElement>('#render')!,
  dry = document.querySelector<HTMLButtonElement>('#dry')!,
  player = document.querySelector('audio')!,
  download = document.querySelector('a')!
const statusLine = document.querySelector('p')!
const benchmark = document.querySelector<HTMLButtonElement>('#benchmark')!
const speed = document.querySelector<HTMLOutputElement>('#speed')!
let revision = 0
let worker: Worker | undefined

benchmark.onclick = () => {
  benchmark.disabled = true
  speed.textContent = 'Measuring…'
  worker?.postMessage({ benchmark: true })
}
const mixes = new Map<boolean, { url: string; frames: number }>()

function selectMix(effects: boolean) {
  const mix = mixes.get(effects)
  if (!mix) return
  const time = player.currentTime
  player.pause()
  player.src = download.href = mix.url
  player.currentTime = time
  download.download = effects ? 'libmsx-mix.wav' : 'libmsx-dry.wav'
  player.hidden = download.hidden = false
  statusLine.textContent =
    (effects ? 'Project effects' : 'Effects bypassed') +
    ' · ' +
    mix.frames.toLocaleString('en') +
    ' frames · 44.1 kHz · 24-bit stereo'
}

function reset() {
  benchmark.hidden = true
  benchmark.disabled = false
  speed.textContent = ''
  revision = 0
  resetSession()
  worker?.terminate()
  for (const mix of mixes.values()) URL.revokeObjectURL(mix.url)
  mixes.clear()
  render.disabled = dry.disabled = false
  render.textContent = 'Render WAV'
  dry.textContent = 'Render without effects'
  player.pause()
  player.removeAttribute('src')
  player.load()
  player.hidden = download.hidden = dry.hidden = render.hidden = true
  statusLine.textContent = ''
}

const example = document.querySelector<HTMLSelectElement>('#example')!
const take = document.querySelector<HTMLElement>('#take')!
const seedInput = document.querySelector<HTMLInputElement>('#seed')!
const variations = document.querySelector<HTMLInputElement>('#variations')!
example.onchange = () => {
  take.hidden = example.value !== '/examples/radio.msx'
  seedInput.value = ''
  variations.checked = true
  form.querySelector('input')!.value = example.value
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
    dry.hidden = render.hidden = true
  }

  worker.onmessage = ({ data }) => {
    if (data.status) output.textContent = data.status
    if (data.speed) {
      benchmark.disabled = false
      speed.textContent = data.speed
    }
    if (data.error) {
      benchmark.disabled = false
      speed.textContent = ''
      statusLine.textContent = data.error
      render.disabled = dry.disabled = false
    }
    if (data.report) {
      benchmark.hidden = false
      output.textContent = data.report
      dry.hidden = render.hidden = false
    }
    if (data.audio && data.revision === revision) {
      mixes.set(data.effects, {
        url: URL.createObjectURL(data.audio),
        frames: data.frames,
      })
      if (data.effects) render.textContent = 'Mix with effects'
      else dry.textContent = 'Mix without effects'
      render.disabled = dry.disabled = false
      selectMix(data.effects)
    }
  }
  const current = worker
  const seed = take.hidden || !seedInput.value ? undefined : seedInput.valueAsNumber
  const vary = !!take.hidden || variations.checked
  void inspect(file, seed, vary, (cue) => {
    revision++
    current.postMessage({ cue })
    for (const mix of mixes.values()) URL.revokeObjectURL(mix.url)
    mixes.clear()
    player.pause()
    player.hidden = download.hidden = true
    render.disabled = dry.disabled = false
    render.textContent = 'Render WAV'
    dry.textContent = 'Render without effects'
    statusLine.textContent = ''
  })
    .then((seed) => {
      if (worker === current && seed !== undefined) current.postMessage({ file, seed, vary })
    })
    .catch((error) => {
      if (worker === current) output.textContent = statusLine.textContent = String(error)
    })
}

function requestMix(effects: boolean) {
  if (mixes.has(effects)) return selectMix(effects)
  render.disabled = dry.disabled = true
  statusLine.textContent = 'Rendering stereo WAV…'
  worker?.postMessage({ effects, revision })
}

render.onclick = () => requestMix(true)

dry.onclick = () => requestMix(false)
