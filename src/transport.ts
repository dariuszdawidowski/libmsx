import type { Cue } from './generator.js'
import type { AudioBackend, AudioConnection, AudioReport } from './backend.js'
import { liveProcessor, type Command, type LiveData, type State, type Control } from './live.js'
import { integer, type TimePosition, type TempoMap } from './time.js'
import type { AudioProcessor } from './renderer.js'

/** Half-open interval. Omitted endpoints use the song boundaries. */
export interface LoopRange {
  start?: TimePosition
  end?: TimePosition
}

/** One live MIDI key. Channel numbers start at zero and velocity defaults to 127. */
export interface Key {
  note: number
  velocity?: number
  channel?: number
}

/** Control notifications and events reported by the audio processor. */
export type TransportEvent =
  'play' | 'pause' | 'resume' | 'seek' | 'stop' | 'loop' | 'unloop' | 'wrap' | 'ended' | 'error'

interface Anchor {
  contextFrame: number
  frame: number
  state: State
  loop?: { start: number; end: number }
}

/** Mirrors the audio clock on the UI thread and maps input timestamps back across seeks and loops. */
export class Transport {
  private connection?: AudioConnection
  private preparing?: Promise<void>
  private processor?: AudioProcessor
  private request = 0
  private starting?: { paused: boolean }
  private revision = 0
  private wraps = 0
  private history: Anchor[] = []
  private listeners = new Set<(event: TransportEvent) => void>()
  private voices = new Map<string, number[]>()
  private nextID = -2
  private range?: LoopRange
  private pending?: TimePosition
  private closed = false
  private current: State = 'stopped'
  private calibration = 0
  private block?: number
  private failure?: Error

  constructor(
    private backend: AudioBackend,
    private source: (rate: number) => Promise<LiveData>,
    private map: TempoMap | undefined,
    offset = 0,
  ) {
    this.calibrate({ milliseconds: offset })
  }

  /** Subscribe to control changes, actual loop wraps, completion and processor errors. */
  on(listener: (event: TransportEvent) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: TransportEvent) {
    for (const listener of this.listeners) listener(event)
  }

  /** Positive offsets compensate late input. This never delays the monitored sound. */
  calibrate({ milliseconds }: { milliseconds: number }) {
    if (!Number.isFinite(milliseconds)) throw RangeError('Invalid calibration')
    this.calibration = milliseconds
  }

  /** Device estimates use seconds. blockSize is the most recently reported output quantum. */
  stats() {
    return {
      ...this.backend.stats(),
      blockSize: this.block,
      latencyFrames: this.processor?.latencyFrames,
      calibrationMs: this.calibration,
    }
  }

  get state() {
    return this.current
  }

  get error() {
    return this.failure
  }

  /** True when the output can accept live notes. */
  get ready() {
    return !!this.connection
  }

  /** Prepared half-open range in output frames, or undefined when disabled. */
  get loop() {
    return this.bounds
  }

  private get bounds() {
    if (!this.range || !this.processor) return undefined
    const p = this.processor
    const start = this.range.start ? p.at(this.range.start) : 0,
      end = this.range.end ? p.at(this.range.end) : p.durationFrames
    if (end <= start || (!p.endless && end > p.durationFrames)) throw RangeError('Invalid loop range')
    return { start, end }
  }

  private describe(frames: number) {
    const rate = this.processor?.sampleRate ?? 44100
    const time = this.map?.time({ frames, sampleRate: rate }, { sampleRate: rate })
    return { ...time, frames, sampleRate: rate, seconds: frames / rate, milliseconds: (frames * 1000) / rate }
  }

  private locate(contextFrame: number) {
    let anchor: Anchor | undefined
    for (let i = this.history.length - 1; i >= 0; i--)
      if (this.history[i].contextFrame <= contextFrame) {
        anchor = this.history[i]
        break
      }
    if (!anchor) return this.describe(0)
    let frame = anchor.frame
    if (anchor.state === 'playing') {
      frame += Math.max(0, Math.floor(contextFrame - anchor.contextFrame))
      const loop = anchor.loop
      if (loop && frame >= loop.end) frame = loop.start + ((frame - loop.start) % (loop.end - loop.start))
    }
    return this.describe(this.endless ? frame : Math.min(this.processor?.durationFrames ?? 0, frame))
  }

  /** Render head in device frames, seconds and optional musical coordinates. */
  get position() {
    return this.locate(this.backend.clock())
  }

  /** Estimated position reaching the speakers, before user calibration. */
  get audible() {
    return this.locate(this.backend.clock(performance.now()))
  }

  /** True when the player continues generating phrases past the preview duration. */
  get endless() {
    return this.processor?.endless ?? false
  }

  /** Timeline or generated preview length after preparation, excluding tails. */
  get duration() {
    return this.describe(this.processor?.durationFrames ?? 0)
  }

  get frames() {
    return this.position.frames
  }

  get seconds() {
    return this.position.seconds
  }

  get ticks() {
    return this.position.ticks
  }

  get bpm() {
    return this.position.bpm
  }

  /** Converts a performance-origin timestamp such as PointerEvent.timeStamp to calibrated song time. */
  time({ timestamp }: { timestamp: number }) {
    if (!Number.isFinite(timestamp)) throw RangeError('Invalid timestamp')
    return this.locate(this.backend.clock(timestamp - this.calibration))
  }

  private remember(contextFrame: number, frame: number, state: State) {
    this.history.push({ contextFrame, frame, state, loop: this.bounds })
    if (this.history.length > 512) this.history.shift()
  }

  private report = (r: AudioReport) => {
    if (this.closed || r.revision !== this.revision) return
    this.block = r.blockSize
    this.remember(r.contextFrame, r.frame, r.state)
    const previous = this.current
    this.current = r.state
    if (r.wraps > this.wraps) this.emit('wrap')
    this.wraps = r.wraps
    if (previous !== 'ended' && r.state === 'ended') this.emit('ended')
  }

  /** Open audio in the user gesture, load samples, and prepare the worklet before accepting pad input. */
  async prepare() {
    if (this.closed) throw Error('Song disposed')
    if (this.connection) {
      await this.backend.open()
      return
    }
    if (!this.preparing)
      this.preparing = this.initialize().finally(() => {
        this.preparing = undefined
      })
    return this.preparing
  }

  private async initialize() {
    const rate = await this.backend.open()
    if (this.closed) throw Error('Song disposed')
    const plan = await this.source(rate)
    if (this.closed) throw Error('Song disposed')
    this.processor = liveProcessor(plan)
    this.map = this.processor.map
    const connection = await this.backend.connect(plan, this.report, (error) => {
      this.failure = error
      this.current = 'stopped'
      this.emit('error')
    })
    if (this.closed) {
      connection.close()
      throw Error('Song disposed')
    }
    try {
      const bounds = this.bounds
      this.connection = connection
      if (bounds) this.sendLoop(bounds)
    } catch (error) {
      connection.close()
      this.connection = undefined
      throw error
    }
  }

  private send(command: Command, state: State, frame: number) {
    this.current = state
    this.remember(this.backend.clock(), frame, state)
    this.connection!.send(command, ++this.revision)
    this.emit(command.type as TransportEvent)
  }

  /** Start at zero, a previous seek, or a requested position. A paused session resumes by default. */
  async play({ start }: { start?: TimePosition } = {}) {
    const request = ++this.request
    // A gesture may arrive before the first sample bank or device is ready.
    const intent = { paused: false }
    this.starting = intent
    try {
      await this.prepare()
    } finally {
      if (this.starting === intent) this.starting = undefined
    }
    if (this.closed || request !== this.request) return
    if (!start && this.current === 'paused') {
      if (!intent.paused) this.resume()
      return
    }
    const p = this.processor!
    const position = start ?? this.pending
    const frame = position ? p.at(position) : (this.bounds?.start ?? 0)
    if (!p.endless && frame >= p.durationFrames) throw RangeError('Playback start outside song')
    const point = p.checkpoint(frame)
    this.pending = undefined
    this.voices.clear()
    if (intent.paused) this.send({ type: 'pause', point }, 'paused', frame)
    else this.send({ type: 'play', point }, 'playing', frame)
  }

  /** Freeze the render cursor and active voices. */
  pause() {
    if (this.starting) this.starting.paused = true
    if (this.current === 'playing') this.send({ type: 'pause' }, 'paused', this.frames)
  }

  /** Continue the frozen voices from their current sample positions. */
  resume() {
    if (this.starting) this.starting.paused = false
    if (this.current === 'paused') this.send({ type: 'resume' }, 'playing', this.frames)
  }

  /** Release voices and return to frame zero, keeping the loop setting. */
  stop() {
    this.request++
    this.starting = undefined
    this.pending = undefined
    this.voices.clear()
    if (this.connection) this.send({ type: 'stop' }, 'stopped', 0)
  }

  /** Reconstruct the controller and voice state at the target, resetting effect history. */
  seek(position: TimePosition) {
    const p = this.processor
    if (!p || !this.connection) {
      this.pending = position
      return
    }
    const frame = p.at(position)
    const point = p.checkpoint(frame)
    this.voices.clear()
    this.pending = this.current === 'stopped' ? position : undefined
    this.send({ type: 'seek', point }, this.current === 'ended' ? 'paused' : this.current, frame)
  }

  private sendLoop({ start, end }: { start: number; end: number }) {
    this.send({ type: 'loop', point: this.processor!.checkpoint(start), end }, this.current, this.frames)
  }

  /** First future phrase with at least 100 ms of lead time, or bar one while stopped. */
  nextPhrase({ bars }: { bars: number }) {
    integer(bars, 'bars', 1)
    if (this.current === 'stopped') return 1
    if (!this.map) throw Error('Expected a MIDI clock')
    const head = this.map.time({ seconds: this.seconds + 0.1 }).bar
    return 1 + Math.ceil(head / bars) * bars
  }

  /** Keep live playback and control-thread seek checkpoints on the same timeline. */
  schedule(cues: readonly Cue[]) {
    if (this.preparing || this.starting) throw Error('Wait for playback preparation')
    if (this.range) throw Error('Clear the loop before changing the arrangement')
    if (!this.connection) return
    this.processor!.schedule(cues)
    this.connection.send({ type: 'schedule', cues }, this.revision)
  }

  /** Loop the entire song or an explicit range with sample-accurate boundaries. */
  setLoop(range: LoopRange = {}) {
    const previous = this.range
    this.range = range
    try {
      if (this.connection) this.sendLoop(this.bounds!)
    } catch (error) {
      this.range = previous
      throw error
    }
  }

  /** Continue past the loop boundary on the next pass. */
  clearLoop() {
    this.range = undefined
    if (this.connection) this.send({ type: 'unloop' }, this.current, this.frames)
  }

  /** Send immediate input after prepare. A key release matches the oldest outstanding press. */
  input(id: string, key: Key, kind: 'noteOn' | 'noteOff' | 'trigger', quantize?: false | { ticks: number }) {
    if (!this.connection) throw Error('Call prepare() before live input')
    const grid = quantize ? integer(quantize.ticks, 'grid', 1, 0xfffffff) : undefined
    if (grid && (!this.map || kind !== 'trigger')) throw Error('Quantization requires a MIDI pad')
    const channel = integer(key.channel ?? 0, 'channel', 0, 15),
      noteNumber = integer(key.note, 'note', 0, 127)
    const velocity = kind === 'noteOff' ? 0 : integer(key.velocity ?? 127, 'velocity', 1, 127)
    const name = id + ':' + channel + ':' + noteNumber
    const held = this.voices.get(name) ?? []
    const trigger = kind === 'noteOff' ? held.shift() : this.nextID--
    if (trigger === undefined) return
    if (kind === 'noteOff' && !held.length) this.voices.delete(name)
    if (kind === 'noteOn') {
      held.push(trigger)
      this.voices.set(name, held)
    }
    this.connection.send(
      {
        type: 'input',
        id,
        trigger,
        grid,
        oneShot: kind === 'trigger',
        event: { type: kind === 'noteOff' ? 'noteOff' : 'noteOn', channel, noteNumber, velocity, tick: 0 },
      },
      this.revision,
    )
  }

  /** Forward editable mixer controls. Structural edits require a fresh session. */
  mix(id: string, settings: Control) {
    this.connection?.send({ type: 'mix', id, settings }, this.revision)
  }

  /** Disconnect output and stop delivering transport events. */
  async dispose() {
    this.closed = true
    this.connection?.close()
    this.connection = undefined
    this.processor = undefined
    this.listeners.clear()
    this.current = 'stopped'
    this.history = []
    this.voices.clear()
  }
}
