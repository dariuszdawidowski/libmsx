import { expect, it } from 'vitest'
import {
  AudioSample,
  MemoryProvider,
  MusicEngine,
  MidiFile,
  MidiTrack,
  type AudioBackend,
  type AudioReport,
  type LiveData,
  type Command,
} from '../../src/index.js'
import { LivePlayer } from '../../src/live.js'

const rate = 8000
const at = (frames: number) => ({ frames, sampleRate: rate })

// Drive the exact worklet DSP with a deterministic device clock and no timers.
class Device implements AudioBackend {
  frame = 0
  revision = 0
  player?: LivePlayer
  report?: (r: AudioReport) => void
  disposed = false

  async open() {
    return rate
  }

  async connect(data: LiveData, report: (r: AudioReport) => void) {
    this.player = new LivePlayer(structuredClone(data))
    this.report = report
    return {
      send: (command: Command, revision: number) => {
        this.revision = revision
        this.player!.command(structuredClone(command))
      },
      close: () => {
        this.player = undefined
      },
    }
  }

  clock(timestamp?: number) {
    return timestamp === undefined ? this.frame : timestamp * 8 - 2
  }

  stats() {
    return { sampleRate: rate, outputLatency: 2 / rate }
  }

  async dispose() {
    this.disposed = true
  }

  pull(count: number) {
    const l = new Float32Array(count),
      r = l.slice(),
      p = this.player!
    p.process(l, r)
    this.frame += count
    this.report!({
      contextFrame: this.frame,
      frame: p.processor.position,
      state: p.state,
      revision: this.revision,
      wraps: p.wraps,
      blockSize: count,
    })
    return [...l]
  }
}

async function setup() {
  const provider = new MemoryProvider(),
    backend = new Device()
  const engine = new MusicEngine({ provider, backend, panLaw: 0 })
  const sample = new AudioSample([Float32Array.of(1, 0.75, 0.5, 0.25)], rate)
  await sample.save({ file: 'a.wav', bitDepth: '32f', provider })
  await provider.write('bank.sfz', new TextEncoder().encode('<region> key=60 sample=a.wav loop_mode=loop_continuous'))
  const midi = new MidiFile({
    ppq: 4000,
    tracks: [
      new MidiTrack([
        { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 127, tick: 1 },
        { type: 'controller', channel: 0, controllerType: 64, value: 127, tick: 2 },
        { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 0, tick: 3 },
        { type: 'controller', channel: 0, controllerType: 64, value: 0, tick: 9 },
        { type: 'endOfTrack', tick: 12 },
      ]),
    ],
  })
  const song = await engine.create({
    file: 'test.msx',
    midi,
    data: {
      version: 1,
      project: { midi: 'a.mid' },
      track: { keys: { instrument: 'bank.sfz', midi: 0, bus: 'group' } },
      bus: { group: {} },
    },
  })
  return { engine, song, backend }
}

it('matches offline PCM through pause, resume, seek across pedal events and end', async () => {
  const { engine, song, backend } = await setup()
  const expected = [...(await song.renderToBuffer({ sampleRate: rate })).channels[0]]
  const events: string[] = []
  song.transport.on((e) => events.push(e))
  await song.play()
  expect(backend.pull(4)).toEqual(expected.slice(0, 4))
  song.pause()
  expect(backend.pull(5)).toEqual([0, 0, 0, 0, 0])
  expect(song.transport.frames).toBe(4)
  song.resume()
  expect(backend.pull(3)).toEqual(expected.slice(4, 7))
  song.seek(at(6))
  expect(backend.pull(8)).toEqual([...expected.slice(6), 0, 0])
  expect(song.transport.state).toBe('ended')
  expect(events).toEqual(['play', 'pause', 'resume', 'seek', 'ended'])
  song.stop()
  song.seek(at(4))
  expect(backend.pull(3)).toEqual([0, 0, 0])
  await song.play()
  expect(backend.pull(3)).toEqual(expected.slice(4, 7))
  await engine.dispose()
  expect(backend.disposed).toBe(true)
  expect(backend.player).toBeUndefined()
  await expect(song.play()).rejects.toThrow(/disposed/)
})

it('loops multiple times in one quantum and resumes the remainder when cleared', async () => {
  const { song, backend } = await setup()
  song.loop({ start: at(2), end: at(5) })
  await song.play()
  expect(backend.pull(8)).toEqual([0.75, 0.5, 0.25, 0.75, 0.5, 0.25, 0.75, 0.5])
  expect(song.transport.frames).toBe(4)
  expect(() => song.loop({ start: at(3), end: at(3) })).toThrow()
  song.unloop()
  expect(backend.pull(3)).toEqual([0.25, 1, 0.75])
  song.loop()
  song.seek(at(11))
  expect(backend.pull(4)).toEqual([0, 0, 1, 0.75])
})

it('handles immediate pad input, mute, solo routing and gain without restarting the backing track', async () => {
  const { song, backend } = await setup()
  await song.prepare()
  song.trigger({ track: 'keys', note: 60 })
  expect(backend.pull(6)).toEqual([1, 0.75, 0.5, 0.25, 0, 0])
  expect(song.transport.frames).toBe(0)
  await song.play()
  song.track('keys').mute = true
  expect(backend.pull(3)).toEqual([0, 0, 0])
  song.track('keys').mute = false
  song.bus('group').gain = -6
  song.master.pan = 1
  expect(backend.pull(1)).toEqual([0])
  song.master.pan = 0
  expect(backend.pull(1)[0]).toBeCloseTo(0.25 * 10 ** (-6 / 20))
  song.stop()
  expect(backend.pull(2)).toEqual([0, 0])
})

it('projects timestamps against historical output anchors and accounts for calibration', async () => {
  const { song, backend } = await setup()
  await song.play()
  backend.pull(8)
  expect(song.time({ timestamp: 1 }).frames).toBe(6)
  song.transport.calibrate({ milliseconds: 0.25 })
  expect(song.time({ timestamp: 1 }).frames).toBe(4)
  song.seek(at(2))
  backend.pull(5)
  expect(song.time({ timestamp: 1 }).frames).toBe(4)
  expect(song.time({ timestamp: 2 }).frames).toBe(6)
  expect(song.transport.stats().blockSize).toBe(5)
})

it('plays a standalone held key and releases it without a sequence', async () => {
  const { engine, backend } = await setup()
  const instrument = await engine.instrument({ file: 'bank.sfz' })
  engine.samples.releaseUnused()
  expect(engine.samples.stats().referencedSamples).toBe(1)
  instrument.noteOn({ note: 60 })
  expect(backend.pull(5)).toEqual([1, 0.75, 0.5, 0.25, 1])
  instrument.noteOff({ note: 60 })
  expect(backend.pull(2)).toEqual([0, 0])
  await instrument.dispose()
  engine.samples.releaseUnused()
  expect(engine.samples.stats().cachedSamples).toBe(0)
  expect(backend.player).toBeUndefined()
  await engine.dispose()
})

it('lets stop cancel a pending start', async () => {
  const { song, backend } = await setup()
  const pending = song.play()
  song.stop()
  await pending
  expect(backend.pull(4)).toEqual([0, 0, 0, 0])
  expect(song.transport.state).toBe('stopped')
})

it('honors pause during startup and resumes at the requested frame', async () => {
  const { engine, song, backend } = await setup()
  const expected = (await song.renderToBuffer({ sampleRate: rate })).channels[0]
  const start = song.play({ start: at(3) })
  song.pause()
  await start
  expect(song.transport.state).toBe('paused')
  expect(backend.pull(4)).toEqual([0, 0, 0, 0])
  expect(song.transport.frames).toBe(3)
  song.resume()
  expect(backend.pull(2)).toEqual([...expected.slice(3, 5)])
  song.pause()
  const pending = song.play()
  song.pause()
  await pending
  expect(backend.pull(2)).toEqual([0, 0])
  expect(song.transport.frames).toBe(5)
  await engine.dispose()
})

it('schedules optional pad quantization inside a block and retains raw input by default', async () => {
  const { engine, song, backend } = await setup()
  song.sequence({ track: 'keys' }).remove({ range: {} })
  await song.play()
  backend.pull(1)
  song.trigger({ track: 'keys', note: 60, quantize: { ticks: 4 } })
  expect(backend.pull(6)).toEqual([0, 0, 0, 1, 0.75, 0.5])
  song.seek(at(1))
  song.trigger({ track: 'keys', note: 60, quantize: false })
  expect(backend.pull(2)).toEqual([1, 0.75])
  expect(song.sequence({ track: 'keys' }).notes).toEqual([])
  await engine.dispose()
})

it('wraps pending hits, cancels them on seek and follows tempo changes', async () => {
  const { engine, song, backend } = await setup()
  const track = song.sequence({ track: 'keys' })
  track.remove({ range: {} })
  track.events.splice(1, 0, { type: 'setTempo', tick: 2, microsecondsPerBeat: 1000000 })
  song.loop({ end: at(10) })
  await song.play()
  backend.pull(1)
  const pad = { track: 'keys', note: 60, quantize: { ticks: 4 } }
  song.trigger(pad)
  expect(backend.pull(6)).toEqual([0, 0, 0, 0, 0, 1])
  expect(song.transport.bpm).toBe(60)
  backend.pull(2)
  song.trigger(pad)
  expect(backend.pull(3)).toEqual([0.25, 1, 0.75])
  song.trigger(pad)
  song.seek(at(7))
  expect(backend.pull(3)).toEqual([0, 0, 0])
  await engine.dispose()
})

it('restores tick automation on wrap and seek and follows live solo changes', async () => {
  const { song, backend, engine } = await setup()
  song.bus('group').automation = {
    gain: [
      { ticks: 0, value: 0, curve: 'step' },
      { ticks: 3, value: -6 },
    ],
  }
  song.loop({ start: at(1), end: at(5) })
  await song.play()
  const first = backend.pull(4)
  expect(first[0]).toBe(1)
  expect(first[2]).toBeCloseTo(0.5 * 10 ** (-6 / 20))
  expect(backend.pull(4)).toEqual(first)
  song.seek(at(3))
  expect(backend.pull(2)).toEqual(first.slice(2))
  song.bus('group').solo = true
  expect(backend.pull(4)).toEqual(first)
  song.bus('group').solo = false
  expect(backend.pull(4)).toEqual(first)
  await engine.dispose()
})

it('streams past the preview, seeks and loops reproducibly with bounded phrase cursors', async () => {
  const { engine, backend, song: base } = await setup()
  const midi = base.midi!
  const track = midi.tracks[0]
  track.add({ note: 60, velocity: 127, start: { ticks: 16003 }, duration: { ticks: 3 } })
  const song = await engine.create({
    file: 'radio.msx',
    midi,
    data: {
      version: 1,
      project: { midi: 'clock.mid', bars: 1, seed: 123 },
      track: { keys: { midi: 0, instrument: 'bank.sfz' } },
      pattern: { a: { track: 0, bars: 1 }, b: { track: 0, startBar: 2, bars: 1 } },
      generator: { keys: { patterns: ['a', 'b'] } },
    },
  })
  await song.play()
  expect(song.transport.endless).toBe(true)
  expect(song.transport.duration.frames).toBe(16000)
  const expected = await song.renderToBuffer({ sampleRate: rate, end: { bar: 4 }, blockSize: 73 })
  const live = backend.pull(48000)
  expect(live.length).toBe(expected.frameCount)
  expect(live.every((v, i) => v === expected.channels[0][i])).toBe(true)
  expect(live[16001]).toBe(0)
  expect(live[16003]).toBe(1)
  expect(live[32001]).toBe(1)
  expect(song.transport.frames).toBe(48000)
  expect(song.transport.state).toBe('playing')
  song.seek({ bar: 3, tick: 2 })
  expect(backend.pull(8)).toEqual(live.slice(32002, 32010))
  song.loop({ start: at(16002), end: at(16007) })
  song.seek(at(16002))
  const phrase = live.slice(16002, 16007)
  expect(backend.pull(10)).toEqual([...phrase, ...phrase])
  song.stop()
  expect(backend.pull(3)).toEqual([0, 0, 0])
  expect(MidiFile.parse(song.generate({ bars: 3 }).encode()).tracks[1].notes.map((n) => n.startTick)).toEqual([
    1, 16003, 32001,
  ])
  await engine.dispose()
})

it('matches generated audio across devices, seeks and dry comparisons', async () => {
  const { engine, backend } = await setup()
  const track = new MidiTrack()
  track.add({ note: 60, velocity: 100, start: { ticks: 6 }, duration: { ticks: 3 } })
  const midi = new MidiFile({ ppq: 4000, tracks: [track] })
  const song = await engine.create({
    file: 'variation.msx',
    midi,
    data: {
      version: 1,
      project: { midi: 'v.mid', bars: 3, seed: 42 },
      track: { keys: { midi: 0, instrument: 'bank.sfz' } },
      pattern: { a: { track: 0, bars: 1 } },
      generator: {
        keys: {
          patterns: ['a'],
          cycle: ['vary', 'rest', 'original'],
          variation: { repeat: 1, repeatTicks: 12, velocity: 8, timing: 2 },
        },
      },
    },
  })
  song.variations = false
  expect(song.generate().tracks[1].notes.map((n) => n.startTick)).toEqual([6, 32006])
  song.variations = true
  expect(song.generate().tracks[1].notes).toHaveLength(3)
  expect(song.phrase({ track: 'keys', bar: 2 }).events).toEqual([])
  const expected = await song.renderToBuffer({ sampleRate: rate, blockSize: 73 })
  await song.play()
  const live = backend.pull(48000)
  expect(live.every((v, i) => v === expected.channels[0][i])).toBe(true)
  expect(live.slice(15, 24).some(Boolean)).toBe(true)
  song.seek(at(12))
  expect(backend.pull(16)).toEqual(live.slice(12, 28))
  await engine.dispose()
})

it('switches sections inside a live block, gates layers, and replays the same timeline on seek and export', async () => {
  const { engine, backend } = await setup()
  const track = new MidiTrack()
  for (const ticks of [1, 16007]) track.add({ note: 60, velocity: 127, start: { ticks }, duration: { ticks: 3 } })
  const midi = new MidiFile({ ppq: 4000, tracks: [track] })
  const song = await engine.create({
    file: 'adaptive.msx',
    seed: 1994,
    midi,
    data: {
      version: 1,
      project: { midi: 'v.mid', bars: 4, seed: 42 },
      track: { keys: { midi: 0, instrument: 'bank.sfz' } },
      pattern: { a: { track: 0, bars: 1 }, b: { track: 0, startBar: 2, bars: 1 } },
      generator: { keys: { patterns: ['a', 'b'], shuffle: 'band', minIntensity: 0.5 } },
    },
  })
  expect(song.seed).toBe(1994)
  expect(song.document.data.project.seed).toBe(42)
  expect(() => song.adapt({ group: 'none' })).toThrow(/group/)
  expect(() => song.adapt({ group: 'band', section: 3 })).toThrow(/section/)
  expect(() => song.adapt({ group: 'band', intensity: NaN })).toThrow(/intensity/)
  expect(song.adapt({ group: 'band', section: 1 }).bar).toBe(1)
  await song.play()
  const first = backend.pull(333)
  expect(first[1]).toBe(1)
  expect(() => song.adapt({ group: 'band', bar: 1 })).toThrow(/bar/)
  song.adapt({ group: 'band', section: 1 })
  expect(song.adapt({ group: 'band', section: 2, intensity: 0.5 }).bar).toBe(2)
  song.adapt({ group: 'band', bar: 3, intensity: 0.2 })
  song.adapt({ group: 'band', bar: 4, section: 1 })
  const live = first.concat(backend.pull(64000 - first.length))
  expect(() => song.clearCues()).toThrow(/Stop/)
  expect(live[16007]).toBe(1)
  expect(song.phrase({ track: 'keys', bar: 3 }).mode).toBe('rest')
  expect(song.generate().tracks[1].notes.map((n) => n.startTick)).toEqual([1, 16007, 48001])
  const offline = await song.renderToBuffer({ sampleRate: rate, blockSize: 73 })
  expect(live.every((v, i) => v === offline.channels[0][i])).toBe(true)
  song.seek(at(16006))
  expect(backend.pull(8)).toEqual(live.slice(16006, 16014))
  song.loop({ start: at(16006), end: at(16014) })
  expect(() => song.adapt({ group: 'band' })).toThrow(/loop/)
  song.seek(at(16006))
  expect(backend.pull(16)).toEqual([...live.slice(16006, 16014), ...live.slice(16006, 16014)])
  song.stop()
  song.unloop()
  song.clearCues()
  expect(song.generate().tracks[1].notes).toHaveLength(4)
  await engine.dispose()
})

it('applies explicit seeds to ordinary MIDI sessions and rejects invalid creation asynchronously', async () => {
  const { engine, song } = await setup()
  try {
    await expect(
      engine.create({
        file: 'invalid.msx',
        data: { version: 1, project: {}, track: {} },
        midi: song.midi,
      }),
    ).rejects.toThrow(/project.midi/)
    const copy = await engine.create({
      file: 'ordinary.msx',
      data: {
        version: 1,
        project: { midi: 'ordinary.mid', seed: 42 },
        track: { keys: { midi: 0, instrument: 'bank.sfz' } },
      },
      midi: song.midi,
      seed: 0,
    })
    expect(copy.seed).toBe(0)
    await copy.save()
    expect((await engine.load({ file: 'ordinary.msx' })).seed).toBe(42)
    expect((await engine.load({ file: 'ordinary.msx', seed: 1994 })).seed).toBe(1994)
  } finally {
    await engine.dispose()
  }
})
