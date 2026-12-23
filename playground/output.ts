/** Route live PCM independently of the rendered WAV preview. No device opens before Play. */
export class MonitorOutput {
  private meter?: AnalyserNode
  private samples = new Float32Array(2048)
  private stream?: MediaStreamAudioDestinationNode
  private player = new Audio()
  private context?: AudioContext
  private last = 0

  constructor(
    private button: HTMLButtonElement,
    private level: HTMLOutputElement,
  ) {
    button.disabled = true
  }

  /** The backend calls this once the gesture-created context is available. */
  connect(context: unknown) {
    if (!(context instanceof AudioContext)) throw Error('Expected a browser audio context')
    this.context = context
    const meter = (this.meter = context.createAnalyser())
    meter.fftSize = this.samples.length
    meter.connect(context.destination)
    this.button.disabled = typeof context.createMediaStreamDestination !== 'function'
    return meter
  }

  /** Keep low-latency output connected until the alternate player has actually started. */
  async toggle() {
    const context = this.context,
      meter = this.meter
    if (!context || !meter) return
    this.button.disabled = true
    try {
      if (this.stream) {
        meter.connect(context.destination)
        this.release()
      } else {
        const stream = context.createMediaStreamDestination()
        this.stream = stream
        meter.connect(stream)
        this.player.srcObject = stream.stream
        await Promise.all([context.resume(), this.player.play()])
        if (this.stream !== stream) return
        meter.disconnect(context.destination)
        this.button.textContent = 'Use direct output'
        this.button.setAttribute('aria-pressed', 'true')
      }
    } catch (error) {
      this.release()
      if (this.context) throw error
    } finally {
      if (this.context) this.button.disabled = false
    }
  }

  /** Recover after the browser suspended output in the background. */
  async resume() {
    if (!this.context) return
    await Promise.all([this.context.resume(), this.stream ? this.player.play() : undefined])
  }

  /** Display the live signal before routing it to either browser output. */
  draw() {
    const now = performance.now()
    if (!this.meter || !this.context || now - this.last < 100) return
    this.last = now
    this.meter.getFloatTimeDomainData(this.samples)
    let peak = 0
    for (const value of this.samples) peak = Math.max(peak, Math.abs(value))
    this.level.textContent =
      (this.stream ? 'Media' : 'Direct') +
      ' · ' +
      this.context.state +
      ' · ' +
      (peak > 0.00001 ? (20 * Math.log10(peak)).toFixed(1) + ' dBFS' : 'silent')
  }

  private release() {
    this.player.pause()
    this.player.srcObject = null
    if (this.stream) {
      this.meter?.disconnect(this.stream)
      for (const track of this.stream.stream.getTracks()) track.stop()
      this.stream = undefined
    }
    this.button.textContent = 'Use media output'
    this.button.setAttribute('aria-pressed', 'false')
  }

  /** Detach the media stream before the previous project closes its context. */
  dispose() {
    this.release()
    this.meter?.disconnect()
    this.context = undefined
    this.meter = undefined
    this.level.textContent = ''
    this.button.disabled = true
  }
}
