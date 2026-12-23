import { mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AudioSample, MidiFile, MusicEngine } from 'libmsx'

// Each run creates a complete, editable project without downloading a sample pack.
const directory = await mkdtemp('first-beat-')
const file = (name) => join(directory, name)
const rate = 44100
let seed = 1994

function noise() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2147483648 - 1
}

async function drum(name, seconds, signal) {
  const pcm = Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => signal(i / rate))
  await new AudioSample([pcm], rate).save({ file: file(name + '.wav'), bitDepth: 16 })
}

await drum(
  'kick',
  0.45,
  (t) => 0.85 * Math.exp(-12 * t) * Math.sin(2 * Math.PI * (49 * t + 2.4 * (1 - Math.exp(-55 * t)))),
)
await drum('snare', 0.3, (t) => Math.exp(-22 * t) * (0.55 * noise() + 0.25 * Math.sin(2 * Math.PI * 185 * t)))
let previous = 0
await drum('hat', 0.13, (t) => {
  const current = noise()
  const high = current - previous
  previous = current
  return 0.18 * high * Math.exp(-46 * t)
})
await writeFile(
  file('kit.sfz'),
  `<global> loop_mode=one_shot
<region> key=36 sample=kick.wav
<region> key=38 sample=snare.wav
<region> key=42 sample=hat.wav
`,
)

const midi = new MidiFile({ format: 0, ppq: 960, bpm: 87 })
const track = midi.tracks[0]

function hit(note, ticks, velocity) {
  track.add({ note, velocity, start: { ticks }, duration: { ticks: 110 } })
}

// Delay the offbeats and vary the kick turnaround every second bar.
for (let bar = 0; bar < 4; bar++) {
  const base = bar * 3840
  for (const tick of [0, 1668, 1934, bar % 2 ? 3374 : 2620]) hit(36, base + tick, tick ? 104 : 120)
  for (const tick of [978, 2902]) hit(38, base + tick, 115)
  for (let i = 0; i < 8; i++) hit(42, base + i * 480 + (i % 2 ? 40 : 0), i % 2 ? 76 : 105)
}
const engine = new MusicEngine()
try {
  const song = await engine.create({
    file: file('beat.msx'),
    midi,
    data: {
      version: 1,
      project: { title: 'First beat', midi: 'beat.mid' },
      track: { drums: { midi: 0, instrument: 'kit.sfz' } },
    },
  })
  await song.save()
  await song.render({ file: file('beat.wav'), end: { bar: 5 }, bitDepth: 24 })
  console.log(directory)
} finally {
  await engine.dispose()
}
