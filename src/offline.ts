import type { AudioProcessor, RenderOptions } from './renderer.js'
import { integer } from './time.js'
import { AudioSample } from './wav.js'

/** Consumes a fresh processor from frame zero and returns only the selected interval as stereo PCM. */
export function renderPCM(processor: AudioProcessor, options: RenderOptions) {
  const { sampleRate, blockSize } = processor
  const start = options.start ? processor.at(options.start) : 0
  const stop = options.end ? processor.at(options.end) : processor.durationFrames
  if (stop < start) throw RangeError('End precedes start')
  const end = integer(stop + processor.at({ seconds: options.tailSeconds ?? 0 }), 'end')
  const count = integer(end - start, 'render length', 1)
  const channels = [new Float32Array(count), new Float32Array(count)]
  const l = new Float32Array(blockSize),
    r = new Float32Array(blockSize)
  // Run the prefix to reconstruct envelopes, sustain and deterministic variation.
  while (processor.position < end) {
    const pos = processor.position,
      n = Math.min(blockSize, end - pos)
    processor.process(l, r, n)
    if (pos + n <= start) continue
    const skip = Math.max(start - pos, 0),
      out = pos + skip - start
    channels[0].set(l.subarray(skip, n), out)
    channels[1].set(r.subarray(skip, n), out)
  }
  return new AudioSample(channels, sampleRate)
}
