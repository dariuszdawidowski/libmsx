import { MusicEngine, WavCodec, type Cue, type Song } from '../src/index.js'
const engine = new MusicEngine()
let song: Song | undefined
let loading: Promise<Song> | undefined

self.onmessage = async ({
  data,
}: {
  data: {
    file?: string
    seed?: number
    vary?: boolean
    effects?: boolean
    cue?: Cue
    benchmark?: boolean
    revision?: number
  }
}) => {
  try {
    if (data.file) {
      loading = engine.load({ file: data.file, seed: data.seed })
      song = await loading
      if (data.vary === false) song.variations = false
      self.postMessage({ status: 'Decoding samples…' })
      await song.preload()
      const stats = engine.samples.stats()
      const report = [
        song.title,
        song.midi ? song.midi.ppq + ' PPQ' : 'Audio only',
        ...song.tracks.map((id) => {
          const definition = song?.instruments.get(id)
          return id + ' · ' + (definition ? definition.regions.length + ' regions' : 'audio')
        }),
        stats.cachedSamples + ' WAV files · ' + (stats.decodedBytes / 1048576).toFixed(1) + ' MiB',
      ].join('\n')
      self.postMessage({ report })
    } else if (loading && data.cue) {
      // The inspector can queue a change before this worker has finished opening its own bank.
      const session = await loading
      session.adapt(data.cue)
    } else if (song && data.benchmark) {
      self.postMessage({ speed: await measure(song) })
    } else if (song) {
      const pcm = await song.renderToBuffer({ effects: data.effects })
      const bytes = WavCodec.encode({ sample: pcm, bitDepth: 24 })
      self.postMessage({
        audio: new Blob([Uint8Array.from(bytes)], {
          type: 'audio/wav',
        }),
        frames: pcm.frameCount,
        revision: data.revision,
        effects: data.effects,
      })
    }
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}

/** Batch quanta so reduced timer precision on mobile does not dominate each measurement. */
async function measure(session: Song) {
  const frames = 128,
    rate = 48000,
    batch = 16
  const processor = await session.processor({ sampleRate: rate, blockSize: frames })
  const left = new Float32Array(frames),
    right = new Float32Array(frames)
  const times: number[] = []
  const count = Math.min(300, Math.floor(processor.durationFrames / (frames * batch)))
  if (count < 2) throw Error('Project too short for the DSP check')
  const warm = Math.min(20, Math.floor(count / 4))
  for (let i = 0; i < count; i++) {
    const start = performance.now()
    for (let j = 0; j < batch; j++) processor.process(left, right, frames)
    if (i >= warm) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  const budget = (1000 * batch * frames) / rate
  const average = times.reduce((a, b) => a + b, 0) / times.length
  const p95 = times[Math.ceil(times.length * 0.95) - 1]
  if (!average) throw Error('Timer resolution too low')
  return (
    '48 kHz · 128 frames · ' +
    (budget / average).toFixed(1) +
    '× real time · p95 ' +
    ((100 * p95) / budget).toFixed(1) +
    '% of 16-block budget'
  )
}
