import { MusicEngine } from 'libmsx'

const file = process.argv[2]
if (!file) throw Error('Usage: node examples/play.mjs project.toml')

const engine = new MusicEngine({ latency: 'interactive' })
try {
  const song = await engine.load({ file })
  // Keep the default SIGINT behavior until the audio connection is ready.
  await song.prepare()
  const stop = () => song.stop()
  const finished = new Promise((resolve, reject) => {
    song.transport.on((event) => {
      if (event === 'ended' || event === 'stop') resolve()
      if (event === 'error') reject(song.transport.error)
    })
  })
  process.once('SIGINT', stop)
  try {
    await Promise.all([song.play(), finished])
  } finally {
    process.off('SIGINT', stop)
  }
} finally {
  await engine.dispose()
}
