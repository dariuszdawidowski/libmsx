import type { AutomationPoint } from './project.js'

/** Resolve musical positions once. Reading a lane follows the render head, including backward jumps. */
export class Lane {
  private index = 0
  private points: { frame: number; value: number; slope: number; step: boolean }[] = []

  constructor(points: AutomationPoint[], at: (time: AutomationPoint) => number) {
    for (const point of points) {
      const frame = at(point)
      const previous = this.points.at(-1)
      if (previous?.frame === frame) {
        // Several high-PPQ events can occupy a single device frame. The final value wins.
        this.points.pop()
      }
      this.points.push({ frame, value: point.value, slope: 0, step: point.curve === 'step' })
    }
    for (let i = 0; i + 1 < this.points.length; i++) {
      const current = this.points[i],
        next = this.points[i + 1]
      if (!current.step) current.slope = (next.value - current.value) / (next.frame - current.frame)
    }
  }

  /** Hold the base setting before the first point and the final value after the last. */
  read(frame: number, base: number) {
    if (frame < this.points[this.index].frame) this.index = 0
    while (this.index + 1 < this.points.length && this.points[this.index + 1].frame <= frame) this.index++
    const point = this.points[this.index]
    return frame < point.frame ? base : point.value + (frame - point.frame) * point.slope
  }
}
