import { MonitorOutput } from './output.js'
import { Lane } from '../src/automation.js'
import { MusicEngine, WebAudioBackend, type Cue, type Song, type MixerSettings } from '../src/index.js'

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = (id: string) => el<HTMLInputElement>(id)
const play = el<HTMLButtonElement>('play'),
  seek = input('seek'),
  loop = input('loop')
let engine: MusicEngine | undefined,
  song: Song | undefined,
  animation = 0
let output: MonitorOutput | undefined
const route = el<HTMLButtonElement>('route')
route.onclick = () => void output?.toggle().catch(report)
let dragging = false
let lastBar = 0
const automation: ((frame: number) => void)[] = []

function report(error: unknown) {
  el('status').textContent = String(error)
}

function channel(id: string, settings: MixerSettings, master = false) {
  const row = document.createElement('div')
  const title = document.createElement('span')
  title.textContent = id
  row.append(title)
  const db = document.createElement('output')

  function slider(key: 'gain' | 'pan', min: number, max: number, step: number) {
    const range = document.createElement('input')
    range.type = 'range'
    range.setAttribute('aria-label', id + ' ' + key)
    range.min = String(min)
    range.max = String(max)
    range.step = String(step)
    range.value = String(settings[key] ?? 0)
    const points = settings.automation?.[key]
    if (points) {
      // Draw the same frame-based curves against the audible clock, never a UI timer.
      const map = song!.midi?.map
      let lane: Lane | undefined
      range.disabled = true
      range.title = 'Controlled by project automation'
      automation.push((frame) => {
        if (!lane) {
          const sampleRate = song!.transport.position.sampleRate
          lane = new Lane(points, (time) =>
            time.seconds === undefined ? map!.time(time, { sampleRate }).frames : Math.round(time.seconds * sampleRate),
          )
        }
        const value = lane.read(frame, settings[key] ?? 0)
        range.value = String(value)
        if (key === 'gain') db.textContent = value.toFixed(1) + ' dB'
      })
    }
    range.oninput = () => {
      settings[key] = Number(range.value)
      if (key === 'gain') db.textContent = range.value + ' dB'
    }
    row.append(range)
  }

  slider('gain', -48, 12, 0.5)
  db.textContent = (settings.gain ?? 0) + ' dB'
  row.append(db)
  slider('pan', -1, 1, 0.01)
  for (const key of ['mute', 'solo'] as const) {
    if (master && key === 'solo') continue
    const button = document.createElement('button')
    button.textContent = key[0].toUpperCase()
    button.setAttribute('aria-label', id + ' ' + key)
    button.setAttribute('aria-pressed', String(settings[key] ?? false))
    button.onclick = () => {
      settings[key] = !settings[key]
      button.setAttribute('aria-pressed', String(settings[key]))
    }
    row.append(button)
  }

  el('channels').append(row)
}

function pads(session: Song) {
  const notes: [string, number, string][] = [
    ['kick', 36, 'Kick'],
    ['snare', 38, 'Snare'],
    ['hihat', 42, 'Closed hat'],
    ['hihat', 46, 'Open hat'],
  ]
  for (const [track, note, label] of notes) {
    if (!session.instruments.get(track)?.keys[note].length) continue
    const button = document.createElement('button')
    button.textContent = label
    button.disabled = true
    const index = session.document.data.track[track].midi!
    const map = session.midi!.map
    const generated = Object.hasOwn(session.document.data.generator ?? {}, track)
    const fixed = session.midi!.tracks[index].notes.map((n) => map.time({ ticks: n.startTick }).milliseconds)

    function hit(event: Event) {
      const division = Number(el<HTMLSelectElement>('grid').value)
      const quantize = division ? { ticks: Math.max(1, Math.round(map.ppq / division)) } : false
      session.trigger({ track, note, velocity: 112, quantize })
      const position = session.time({ timestamp: event.timeStamp })
      const time = position.milliseconds
      // Include adjacent bars so early and late taps across a phrase boundary are scored correctly.
      const targets = generated
        ? [position.bar! - 1, position.bar!, position.bar! + 1]
            .filter((bar) => bar > 0)
            .flatMap((bar) =>
              session
                .phrase({ track, bar })
                .events.filter((e) => e.type === 'noteOn' && e.velocity)
                .map((e) => map.time({ ticks: e.tick }).milliseconds),
            )
        : fixed
      const delta = targets.reduce((best, t) => (Math.abs(time - t) < Math.abs(best) ? time - t : best), Infinity)
      el('hit').textContent =
        label +
        (session.transport.state === 'playing' && Math.abs(delta) < 500
          ? ' · ' + (delta > 0 ? '+' : '') + Math.round(delta) + ' ms vs track'
          : '')
    }
    button.onpointerdown = (e) => {
      if (e.button === 0) hit(e)
    }
    button.onclick = (e) => {
      if (e.detail === 0) hit(e)
    }
    el('pads').append(button)
  }
}

function updateLoop() {
  if (!song) return
  try {
    if (loop.checked)
      song.loop({ start: { seconds: input('in').valueAsNumber }, end: { seconds: input('out').valueAsNumber } })
    else song.unloop()
    el('status').textContent = ''
  } catch (error) {
    loop.checked = false
    song.unloop()
    report(error)
  }
}

function updateButton(session: Song) {
  const state = session.transport.state
  const label = state === 'playing' ? 'Pause' : state === 'paused' ? 'Resume' : 'Play'
  if (play.textContent !== label) play.textContent = label
  el('state').textContent = state
}

function display() {
  if (!song) return
  const t = song.transport,
    pos = t.audible
  if (t.endless && pos.bar && lastBar !== pos.bar) {
    lastBar = pos.bar
    const current = song
    const chords = new Set<string>()
    const layers = Object.keys(current.document.data.generator ?? {})
      .map((track) => {
        const phrase = current.phrase({ track, bar: lastBar })
        if (phrase.chord && phrase.events.length) chords.add(phrase.chord)
        if (!phrase.events.length) return track + ' (rest)'
        return phrase.id + (phrase.mode === 'vary' ? ' ~' : '')
      })
      .join(' · ')
    el('phrases').textContent = (chords.size ? 'Chord ' + [...chords].join(' / ') + ' · ' : '') + layers
  }
  for (const draw of automation) draw(pos.frames)
  const centis = Math.floor(pos.seconds * 100)
  el('clock').textContent = Math.floor(centis / 6000) + ':' + ((centis % 6000) / 100).toFixed(2).padStart(5, '0')
  el('beat').textContent = pos.bar ? pos.bar + ' / ' + pos.beat : '—'
  el('tempo').textContent = pos.bpm?.toFixed(1) ?? '—'
  if (t.endless && pos.seconds >= Number(seek.max)) seek.max = String(pos.seconds + t.duration.seconds)
  if (!dragging) seek.value = String(pos.seconds)
  output?.draw()
  const stats = t.stats()
  el('device').textContent = [
    stats.sampleRate + ' Hz',
    (stats.blockSize ?? '—') + ' frames',
    stats.outputLatency === undefined
      ? 'Output latency unavailable'
      : 'Output latency ' + (stats.outputLatency * 1000).toFixed(1) + ' ms',
  ].join(' · ')
  animation = requestAnimationFrame(display)
}

play.onclick = async () => {
  const session = song
  if (!session) return
  if (session.transport.state === 'playing') {
    session.pause()
    return
  }
  document.querySelector('audio')!.pause()
  play.disabled = true
  try {
    if (session.transport.ready) await output?.resume()
    if (song !== session) return
    if (session.transport.state === 'paused') {
      session.resume()
      return
    }
    await session.play()
    if (song !== session) return
    for (const child of document.querySelectorAll<HTMLButtonElement>('#pads button')) child.disabled = false
    for (const id of ['seek', 'stop', 'in', 'out', 'loop']) input(id).disabled = false
    seek.max = String(session.transport.duration.seconds)
    if (!input('out').value) input('out').value = seek.max
    el('hit').textContent = 'Tap a pad to compare timing.'
    cancelAnimationFrame(animation)
    display()
  } catch (error) {
    report(error)
  } finally {
    play.disabled = false
  }
}
el('stop').onclick = () => song?.stop()
seek.oninput = () => {
  dragging = true
}
seek.onchange = () => {
  dragging = false
  song?.seek({ seconds: seek.valueAsNumber })
}
loop.onchange = input('in').onchange = input('out').onchange = updateLoop
input('offset').onchange = () => song?.transport.calibrate({ milliseconds: input('offset').valueAsNumber || 0 })
document.querySelector('audio')!.onplay = (event) => {
  // A queued preview event may arrive after the user has switched back to live audio.
  if (!(event.currentTarget as HTMLAudioElement).paused) song?.pause()
}

/** Release the previous graph and any decoded samples when opening another project. */
export function resetSession() {
  cancelAnimationFrame(animation)
  lastBar = 0
  el('phrases').textContent = ''
  el('phrases').hidden = true
  automation.length = 0
  output?.dispose()
  output = undefined
  void engine?.dispose()
  engine = undefined
  song = undefined
  el('live').hidden = true
  el('channels').replaceChildren()
  el('pads').replaceChildren()
  loop.checked = false
  input('out').value = ''
  seek.value = '0'
  dragging = false
  for (const id of ['seek', 'stop', 'in', 'out', 'loop']) input(id).disabled = true
  play.textContent = 'Play'
}

/** Load metadata before the first gesture. AudioContext creation stays in the play handler. */
export async function inspect(file: string, seed?: number, vary = true, onCue?: (cue: Cue) => void) {
  const monitor = (output = new MonitorOutput(route, el<HTMLOutputElement>('signal')))
  const backend = new WebAudioBackend({ destination: (context) => monitor.connect(context) })
  const owner = (engine = new MusicEngine({ backend }))
  const session = await owner.load({ file, seed })
  if (!vary) session.variations = false
  if (engine !== owner) return
  song = session
  session.transport.calibrate({ milliseconds: input('offset').valueAsNumber || 0 })
  session.transport.on((event) => {
    if (song !== session) return
    updateButton(session)
    if (event === 'error') report(session.transport.error)
  })
  const generated = Object.keys(session.document.data.generator ?? {}).length > 0
  const band = session.document.data.generator?.kick
  el('adaptive').hidden = band?.shuffle !== 'band'
  if (band?.shuffle === 'band') {
    const section = el<HTMLSelectElement>('section')
    section.replaceChildren(
      new Option('Auto', 'auto'),
      ...band.patterns.map((id, i) => new Option(id.replace(/^kick/, ''), String(i + 1))),
    )
    input('intensity').value = '100'
    el('queued').textContent = ''
    el('apply').onclick = () => {
      try {
        const cue = session.adapt({
          group: 'band',
          section: section.value === 'auto' ? 'auto' : Number(section.value),
          intensity: input('intensity').valueAsNumber / 100,
        })
        el('queued').textContent =
          'Bar ' + cue.bar + ' · ' + section.selectedOptions[0].text + ' · ' + Math.round(cue.intensity * 100) + '%'
        onCue?.(cue)
        lastBar = 0
      } catch (error) {
        el('queued').textContent = String(error)
      }
    }
  }
  el('take').hidden = !generated
  el('phrases').hidden = !generated
  el('title').textContent = (session.title ?? 'Untitled') + (generated ? ' · ∞ · Seed ' + session.seed : '')
  el('state').textContent = 'Stopped'
  el('live').hidden = false
  for (const id of session.tracks) channel(id, session.track(id))
  for (const id of Object.keys(session.document.data.bus ?? {})) channel(id, session.bus(id))
  channel('Master', session.master, true)
  pads(session)
  return session.seed
}
