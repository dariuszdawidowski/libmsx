/** A bounded delay line. Reset invalidates history in constant time, including on a loop wrap. */
export class DelayLine {
  private cursor = 0
  private valid = 0
  private buffer: Float32Array

  constructor(length: number) {
    this.buffer = new Float32Array(length)
  }

  /** Read an integer distance of at least one frame behind the next write. */
  read(distance = this.buffer.length) {
    if (distance > this.valid) return 0
    const index = this.cursor - distance
    return this.buffer[index < 0 ? index + this.buffer.length : index]
  }

  /** Advance the line by one sample. */
  write(value: number) {
    this.buffer[this.cursor++] = value
    if (this.cursor === this.buffer.length) this.cursor = 0
    if (this.valid < this.buffer.length) this.valid++
  }

  /** Ignore samples from the previous transport position. */
  reset() {
    this.cursor = this.valid = 0
  }
}
