# Host playback

## Loading and gestures

The caller owns the engine. Await openMusic during scene loading, then bind
play directly to a user gesture. Handle both startup rejection and asynchronous
transport errors.

```ts
import { MusicEngine, type Song } from 'libmsx'

export async function openMusic(engine: MusicEngine, file: string, report: (error: unknown) => void) {
  const song = await engine.load({ file })
  try {
    await song.preload()
  } catch (error) {
    await song.dispose()
    throw error
  }

  const unsubscribe = song.transport.on((event) => {
    if (event === 'error') report(song.transport.error)
  })

  return {
    song,
    play: () => song.play().catch(report),
    async close() {
      unsubscribe()
      await song.dispose()
    },
  }
}
```

If loads overlap, compare a request token after awaiting openMusic. Close a
stale result immediately. Guard repeated gestures during startup. Use
song.pause(), song.resume() and song.stop(). Stop retains the loop and cues.
Seek with `song.seek({ seconds: 12.5 })` or `song.seek({ bar: 5 })`.
Loop ranges are half-open. `song.loop({ start: { bar: 1 }, end: { bar: 5 } })`
plays four bars. Call song.unloop() to remove it. Seeks and wraps reset effect
history and cut live notes.

## Pads and scoring

Call from one input path per hit. Pass a high-resolution timestamp in milliseconds
from the same time origin as performance.now(), such as PointerEvent.timeStamp.
Normalize native timestamps at the host boundary.

```ts
export function hit(song: Song, track: string, note: number, timestamp: number, snap: boolean) {
  if (!song.transport.ready || song.transport.state !== 'playing') return
  const tap = song.time({ timestamp })
  const ppq = song.midi?.ppq
  if (snap && (!ppq || ppq % 4 !== 0)) throw Error('A sixteenth must span whole MIDI ticks')
  const quantize = snap && ppq ? { ticks: ppq / 4 } : false
  song.trigger({ track, note, velocity: 110, quantize })
  return tap.milliseconds
}
```

This example requires an exact sixteenth when snapping. Pick another integer
tick grid when the source PPQ cannot represent it. Immediate monitoring is the
default. Snapping schedules a one-shot at the next available grid frame. Score
the original calibrated tap independently of the scheduled sound.

For authored targets use the mapped MIDI track and channel. Convert each
startTick with `song.time({ ticks: startTick })` to respect tempo changes.
For generated targets inspect `song.phrase({ track, bar })` and filter positive
velocity noteOn events for the requested key. Its ticks are already absolute.
Include neighboring phrases near boundaries and avoid scoring the same target
twice. Cache targets outside the render loop and invalidate affected entries
after cue changes. Keep scoring tolerances in the host.

A positive `song.transport.calibrate({ milliseconds: 15 })` moves the scored
tap 15 ms earlier. Do not subtract output latency again. Transport stats report
device latency in seconds when available. Hardware route detection and warnings
belong to the host.

Use noteOn and noteOff with matching track, channel and note for held sounds.
Handle pointer cancellation and lost focus. For standalone SFZ playback use
`await engine.instrument({ file })` from a gesture, then trigger or hold keys
and await instrument disposal on teardown.

## Adaptive music and mix

- Generated playback continues past its preview. Avoid looping the preview
  to simulate endless playback. Check transport.endless after preparation.
- For a project with shuffle group band, `song.adapt({ group: 'band', section: 2, intensity: 0.6 })`
  requests the second column across grouped layers. Use the returned cue.bar
  to display a pending change. Section numbers start at one. Intensity is 0–1
  and gates layers according to minIntensity. Independent layers keep playing.
- Send complete settings when host state changes. Omitted section selects
  automatic order and omitted intensity means 1. Use section 'auto' to return
  to seeded selection. Do not send cues every frame.
- Without an explicit bar, cues start at bar one while stopped or at an upcoming
  phrase boundary with scheduling headroom. Wait for pending startup and clear
  active loops before adapting. To reset cues, stop, unloop and call
  song.clearCues(). Cues affect subsequent renders and generated MIDI but
  stay out of project saves.
- Update existing mix controls directly, for example `song.master.gain = -3`
  in dB or `song.track('bass').mute = true`. Pan spans −1 to 1. Check automation
  before assigning a fader. Reopen after changing structural resource bindings.
