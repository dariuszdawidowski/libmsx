import { Lane } from './automation.js'
import { routing } from './routing.js'
import type { TimePosition } from './time.js'
import { createEffect, type AudioEffect } from './effects.js'
import type { MixerSettings, ProjectData } from './project.js'

/** Stereo block buffers and post-fader metering for a track, bus or master. */
export class Strip {
  readonly effects: AudioEffect[] = []
  latencyFrames = 0
  readonly left: Float32Array
  readonly right: Float32Array
  /** Linear peaks and RMS for the last flushed block. The same object is updated each time. */
  readonly meter = { peakLeft: 0, peakRight: 0, rmsLeft: 0, rmsRight: 0 }
  readonly sends: { target: Strip; gain: number; enabled: boolean }[] = []
  mainEnabled = true
  gainLane?: Lane
  panLane?: Lane
  private amplitude = 1
  gainLeft = 1
  gainRight = 1

  /** Precomputes gain and balance for a fixed block capacity and optional destination. */
  constructor(
    readonly settings: MixerSettings,
    size: number,
    readonly output?: Strip,
  ) {
    this.settings = { ...settings }
    this.left = new Float32Array(size)
    this.right = new Float32Array(size)
    this.update(settings)
  }

  /** Apply fader changes without rebuilding inserts or resetting their history. */
  update(settings: MixerSettings) {
    Object.assign(this.settings, settings)
    this.settings.mute = settings.mute ?? false
    const gain = settings.mute ? 0 : 10 ** ((settings.gain ?? 0) / 20)
    this.amplitude = gain
    const pan = settings.pan ?? 0
    this.gainLeft = gain * (1 - Math.max(0, pan))
    this.gainRight = gain * (1 + Math.min(0, pan))
  }

  /** Zeros the active buffer prefix before accumulating the next block. */
  clear(n: number) {
    this.left.fill(0, 0, n)
    this.right.fill(0, 0, n)
  }

  /** Runs inserts, applies gain and balance, then adds the result to the destination and updates meters. */
  flush(n: number, left: Float32Array, right: Float32Array, frame: number) {
    for (const effect of this.effects) effect.process(this.left, this.right, n)
    let pl = 0,
      pr = 0,
      sl = 0,
      sr = 0
    for (let i = 0; i < n; i++) {
      let gl = this.gainLeft,
        gr = this.gainRight
      if ((this.gainLane || this.panLane) && !this.settings.mute) {
        const gain = this.gainLane
          ? 10 ** (this.gainLane.read(frame + i, this.settings.gain ?? 0) / 20)
          : this.amplitude
        const pan = this.panLane?.read(frame + i, this.settings.pan ?? 0) ?? this.settings.pan ?? 0
        gl = gain * (1 - Math.max(0, pan))
        gr = gain * (1 + Math.min(0, pan))
      }
      const l = this.left[i] * gl,
        r = this.right[i] * gr
      // Retain post-fader PCM until all dependent inserts have read this quantum.
      this.left[i] = l
      this.right[i] = r
      if (this.mainEnabled) {
        left[i] += l
        right[i] += r
      }
      pl = Math.max(pl, Math.abs(l))
      pr = Math.max(pr, Math.abs(r))
      sl += l * l
      sr += r * r
    }
    for (const { target, gain, enabled } of this.sends) {
      if (!enabled) continue
      for (let i = 0; i < n; i++) {
        target.left[i] += this.left[i] * gain
        target.right[i] += this.right[i] * gain
      }
    }
    this.meter.peakLeft = pl
    this.meter.peakRight = pr
    this.meter.rmsLeft = Math.sqrt(sl / n)
    this.meter.rmsRight = Math.sqrt(sr / n)
  }
}

/** A validated routing graph ordered so each bus receives all inputs before processing its own inserts. */
export class Mixer {
  readonly strips = new Map<string, Strip>()
  /** Maximum cumulative insert latency along any route to master, in frames. */
  readonly latencyFrames: number
  private order: Strip[]

  /** Compiles routing, solo selection and per-strip effect state for a fixed sample rate and block size. */
  constructor(
    data: ProjectData,
    size: number,
    sampleRate: number,
    enabled: boolean,
    at: (time: TimePosition) => number,
    selection?: string[],
    sharedEffects = true,
  ) {
    const master = new Strip(data.master ?? {}, size)
    this.strips.set('master', master)
    const buses = data.bus ?? {}
    for (const id of Object.keys(buses)) {
      const path: string[] = []
      let name: string | undefined = id
      while (name && !this.strips.has(name)) {
        if (path.includes(name)) throw Error('Routing cycle at ' + name)
        path.push(name)
        name = buses[name].bus
      }
      let parent = this.strips.get(name ?? 'master')!
      while (path.length) {
        const child = path.pop()!
        parent = new Strip(buses[child], size, parent)
        this.strips.set(child, parent)
      }
    }
    for (const [id, t] of Object.entries(data.track)) {
      const output = this.strips.get(t.bus ?? 'master')!
      this.strips.set(id, new Strip({ ...t }, size, output))
    }
    const complex = [...this.strips.values()].some(
      (s) => s.settings.send?.length || s.settings.effect?.some((e) => e.type === 'compressor' && e.sidechain),
    )
    this.order = complex ? routing(data).map((id) => this.strips.get(id)!) : [...this.strips.values()].reverse()
    for (const strip of this.order) {
      const { send, automation } = strip.settings
      // Bypassing a wet return must not add another dry copy of the source.
      if (enabled && sharedEffects)
        for (const route of send ?? [])
          strip.sends.push({ enabled: true, target: this.strips.get(route.bus)!, gain: 10 ** ((route.gain ?? 0) / 20) })
      if (automation?.gain) strip.gainLane = new Lane(automation.gain, at)
      if (automation?.pan) strip.panLane = new Lane(automation.pan, at)
    }
    this.refresh(data, selection)
    if (enabled)
      for (const [id, strip] of this.strips) {
        if (!sharedEffects && !Object.hasOwn(data.track, id)) continue
        for (const [i, settings] of (strip.settings.effect ?? []).entries()) {
          if (settings.bypass) continue
          try {
            strip.effects.push(
              createEffect({
                effect: { ...settings },
                sampleRate,
                detector:
                  settings.type === 'compressor' && settings.sidechain
                    ? this.strips.get(settings.sidechain)
                    : undefined,
              }),
            )
          } catch (error) {
            throw Error(id + '.effect[' + i + ']: ' + String(error), { cause: error })
          }
        }
      }
    // Strips are ordered upstream first. Parallel routes contribute their maximum delay.
    for (const strip of this.order) {
      for (const effect of strip.effects) strip.latencyFrames += effect.latencyFrames
      if (strip.output) strip.output.latencyFrames = Math.max(strip.output.latencyFrames, strip.latencyFrames)
    }
    this.latencyFrames = master.latencyFrames
  }

  /** Recompute mute and solo through the bus graph only when a control changes. */
  refresh(data: ProjectData, selection?: string[]) {
    const buses = data.bus ?? {}
    this.strips.get('master')!.update(data.master ?? {})
    for (const [id, b] of Object.entries(buses)) this.strips.get(id)!.update(b)
    for (const [id, t] of Object.entries(data.track)) this.strips.get(id)!.update(t)
    const solo = this.order.some((strip) => strip.settings.solo)
    const feedsSolo = new Set<Strip>()
    const fromSolo = new Set<Strip>()
    // Restrict routes before a soloed strip and leave the downstream return path intact.
    if (solo) {
      for (let i = this.order.length - 1; i >= 0; i--) {
        const s = this.order[i]
        if (
          s.settings.solo ||
          (s.output && feedsSolo.has(s.output)) ||
          s.sends.some((send) => feedsSolo.has(send.target))
        )
          feedsSolo.add(s)
      }
    }
    for (const s of this.order) {
      const pass = !solo || !!s.settings.solo || fromSolo.has(s)
      s.mainEnabled = pass || !!(s.output && feedsSolo.has(s.output))
      if (solo && pass && s.output) fromSolo.add(s.output)
      for (const send of s.sends) {
        send.enabled = pass || feedsSolo.has(send.target)
        if (solo && pass) fromSolo.add(send.target)
      }
      if (!pass && !feedsSolo.has(s)) s.update({ ...s.settings, mute: true })
    }
    for (const [id, t] of Object.entries(data.track)) {
      const s = this.strips.get(id)!
      let muted = s.settings.mute || (selection && !selection.includes(id))
      for (let bus = t.bus; bus; bus = buses[bus].bus) if (buses[bus].mute) muted = true
      if (muted) s.update({ ...t, mute: true })
    }
  }

  /** Discard stale filter history on discontinuous jumps. */
  reset() {
    for (const strip of this.order) for (const effect of strip.effects) effect.reset()
  }

  /** Clears all active strip prefixes without resetting insert state. */
  clear(n: number) {
    for (const strip of this.order) strip.clear(n)
  }

  /** Processes strips upstream first and replaces the requested prefix of the stereo output. */
  finish(left: Float32Array, right: Float32Array, n: number, frame: number) {
    left.fill(0, 0, n)
    right.fill(0, 0, n)
    for (const strip of this.order) strip.flush(n, strip.output?.left ?? left, strip.output?.right ?? right, frame)
  }
}
