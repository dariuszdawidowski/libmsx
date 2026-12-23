import code from 'virtual:libmsx-worklet'
import type { Command, LiveData, State } from './live.js'

/** Playback preferences. Calibration affects timestamp conversion only, in milliseconds. */
export interface PlaybackOptions {
  backend?: AudioBackend
  latency?: 'interactive' | 'balanced' | 'playback'
  calibration?: { offset: { milliseconds: number } }
}

/** A render-clock anchor from the backend, measured in device frames. */
export interface AudioReport {
  revision: number
  contextFrame: number
  frame: number
  state: State
  wraps: number
  blockSize: number
}

/** One independently routed song on a shared output. */
export interface AudioConnection {
  send(command: Command, revision: number): void
  close(): void
}

/** Device boundary. Monotonic input timestamps use the performance.now() time origin. */
export interface AudioBackend {
  open(): Promise<number>
  connect(plan: LiveData, report: (r: AudioReport) => void, onError: (error: Error) => void): Promise<AudioConnection>
  clock(timestamp?: number): number
  stats(): { sampleRate?: number; baseLatency?: number; outputLatency?: number }
  dispose(): Promise<void>
}

interface Context {
  readonly state?: string
  sampleRate: number
  currentTime: number
  baseLatency?: number
  outputLatency?: number
  destination: unknown
  audioWorklet: { addModule(url: string): Promise<void> }
  getOutputTimestamp?(): { contextTime: number; performanceTime: number }
  resume(): Promise<void>
  close(): Promise<void>
}

interface Runtime {
  AudioContext: new (options: object) => Context
  AudioWorkletNode: new (
    ctx: Context,
    name: string,
    options: object,
  ) => {
    port: {
      postMessage(data: unknown): void
      onmessage: ((event: { data: AudioReport & { ready?: boolean } }) => void) | null
      close(): void
    }
    onprocessorerror: ((event: unknown) => void) | null
    connect(output: unknown): void
    disconnect(): void
  }
}

/** Lazy Web Audio output for browsers and the optional node-web-audio-api peer. */
export class WebAudioBackend implements AudioBackend {
  private timestampSupported = true
  private context?: Context
  private runtime?: Runtime
  private opening?: Promise<number>
  private closed = false

  /** The silent sink is for headless Node tests. The default follows device routing. */
  constructor(
    private options: {
      latency?: PlaybackOptions['latency']
      sampleRate?: number
      silent?: boolean
      /** Optional host routing hook. Return an audio node belonging to this context. */
      destination?: (context: unknown) => unknown
    } = {},
  ) {}

  /** Call from a user gesture on the web so resume runs before the first asynchronous load. */
  async open() {
    if (this.closed) throw Error('Audio backend disposed')
    if (!this.opening)
      this.opening = this.initialize().catch(async (error) => {
        await this.context?.close().catch(() => undefined)
        this.context = undefined
        this.opening = undefined
        throw error
      })
    else if (this.context && this.context.state !== 'running') await this.context.resume()
    return this.opening
  }

  private async initialize() {
    const browser = globalThis as unknown as Runtime
    if (browser.AudioContext) this.runtime = browser
    else {
      const peer = 'node-web-audio-api'
      try {
        this.runtime = (await import(/* @vite-ignore */ import.meta.resolve(peer))) as Runtime
      } catch (cause) {
        throw Error('Live audio requires Web Audio or the optional node-web-audio-api package', { cause })
      }
    }
    if (this.closed) throw Error('Audio backend disposed')
    const ctx = (this.context = new this.runtime.AudioContext({
      latencyHint: this.options.latency ?? 'interactive',
      ...(this.options.sampleRate ? { sampleRate: this.options.sampleRate } : {}),
      ...(this.options.silent ? { sinkId: { type: 'none' } } : {}),
    }))
    if (!ctx.audioWorklet) throw Error('AudioWorklet requires a secure context')
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
    try {
      await Promise.all([ctx.resume(), ctx.audioWorklet.addModule(url)])
    } finally {
      URL.revokeObjectURL(url)
    }
    return ctx.sampleRate
  }

  /** Installs a prepared arrangement and waits for worklet initialization before accepting notes. */
  async connect(
    plan: LiveData,
    report: (r: AudioReport) => void,
    onError: (error: Error) => void,
  ): Promise<AudioConnection> {
    const context = this.context
    if (!context || !this.runtime || this.closed) throw Error('Open the backend before connecting')
    const node = new this.runtime.AudioWorkletNode(context, 'libmsx-player', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: plan,
    })
    const close = () => {
      node.port.postMessage({ close: true })
      node.port.onmessage = null
      node.onprocessorerror = null
      node.disconnect()
      node.port.close()
    }
    try {
      await new Promise<void>((resolve, reject) => {
        let ready = false
        node.onprocessorerror = () => {
          const error = Error('AudioWorklet processor failed')
          if (ready) onError(error)
          else reject(error)
        }
        node.port.onmessage = ({ data }) => {
          if (data.ready) {
            ready = true
            resolve()
          } else report(data)
        }
        node.connect(this.options.destination?.(context) ?? context.destination)
      })
    } catch (error) {
      close()
      throw error
    }
    return {
      send(command, revision) {
        if (
          (command.type === 'resume' || command.type === 'play') &&
          (context.state === 'suspended' || context.state === 'interrupted')
        )
          void context.resume().catch(onError)
        node.port.postMessage({ command, revision })
      },
      close,
    }
  }

  /** Context frames now, or the estimated output frame audible at a monotonic timestamp in ms. */
  clock(timestamp?: number) {
    const ctx = this.context
    if (!ctx) return 0
    if (timestamp === undefined) return ctx.currentTime * ctx.sampleRate
    let stamp
    // Some runtimes expose the method but throw until the output clock is implemented.
    if (this.timestampSupported)
      try {
        stamp = ctx.getOutputTimestamp?.()
      } catch {
        this.timestampSupported = false
      }
    if (stamp && stamp.performanceTime > 0 && Number.isFinite(stamp.contextTime))
      return (stamp.contextTime + (timestamp - stamp.performanceTime) / 1000) * ctx.sampleRate
    return (
      (ctx.currentTime + (timestamp - performance.now()) / 1000 - (ctx.baseLatency ?? 0) - (ctx.outputLatency ?? 0)) *
      ctx.sampleRate
    )
  }

  /** Device-reported latencies in seconds. Absent estimates remain undefined. */
  stats() {
    const ctx = this.context
    return { sampleRate: ctx?.sampleRate, baseLatency: ctx?.baseLatency, outputLatency: ctx?.outputLatency }
  }

  /** Closes the device once all song connections have been released. */
  async dispose() {
    if (this.closed) return
    this.closed = true
    await this.context?.close()
  }
}
