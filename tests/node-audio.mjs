import { AudioSample, MemoryProvider, MusicEngine, WebAudioBackend } from 'libmsx'
import assert from 'node:assert/strict'

const provider = new MemoryProvider()
const backend = new WebAudioBackend({ silent: true, sampleRate: 48000 })
const engine = new MusicEngine({ backend, provider })

try {
  const pulse = new Float32Array(4800)
  pulse[0] = 0.5
  await new AudioSample([pulse], 48000).save({ file: 'pulse.wav', provider })
  const song = await engine.create({
    file: 'pulse.toml',
    data: { version: 1, project: {}, track: { pulse: { audio: 'pulse.wav' } } },
  })
  const timeout = AbortSignal.timeout(10000)
  const ended = new Promise((resolve, reject) => {
    song.transport.on((event) => {
      if (event === 'ended') resolve()
      if (event === 'error') reject(song.transport.error)
    })
    timeout.addEventListener('abort', () => reject(timeout.reason), { once: true })
  })
  await Promise.all([song.play(), ended])
  assert.equal(song.transport.frames, pulse.length)
  assert.ok(Number.isFinite(song.transport.audible.seconds))
  assert.ok(song.transport.stats().blockSize > 0)
  song.stop()
  assert.equal(song.transport.state, 'stopped')
  console.log('Node AudioWorklet reached the exact end of the silent-sink test', song.transport.stats())
} finally {
  await engine.dispose()
}
