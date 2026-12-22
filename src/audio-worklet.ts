import { LivePlayer, type Command, type LiveData } from './live.js'

declare const currentFrame: number
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: {
    onmessage: (e: { data: { command: Command; revision: number; close?: boolean } }) => void
    postMessage(message: unknown): void
  }
}
declare function registerProcessor(name: string, ctor: typeof Worklet): void

/** Thin platform adapter. Only PCM frames advance the transport. */
class Worklet extends AudioWorkletProcessor {
  private player: LivePlayer
  private closed = false
  private revision = 0
  private nextReport = 0

  constructor(options: { processorOptions: LiveData }) {
    super()
    this.player = new LivePlayer(options.processorOptions)
    this.port.onmessage = ({ data }) => {
      if (data.close) {
        this.closed = true
        return
      }
      this.player.command(data.command)
      if (data.command.type !== 'input' && data.command.type !== 'mix') {
        this.revision = data.revision
        this.nextReport = 0
      }
    }
    this.port.postMessage({ ready: true })
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.closed) return false
    const [left, right] = outputs[0]
    const p = this.player
    const before = p.state
    p.process(left, right)
    const frame = currentFrame + left.length
    if (this.nextReport === 0 || before !== p.state || (p.state === 'playing' && frame >= this.nextReport)) {
      this.nextReport = frame + sampleRate / 30
      this.port.postMessage({
        revision: this.revision,
        contextFrame: frame,
        frame: p.processor.position,
        state: p.state,
        wraps: p.wraps,
        blockSize: left.length,
      })
    }
    return true
  }
}

registerProcessor('libmsx-player', Worklet)
