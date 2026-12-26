# Project v1

Write a plain UTF-8 TOML file with the .msx extension. The header uses the
libmsx media type convention. Version 1 is the integer schema version,
independent of the library or skill version. Use singular table names.

```toml
mimetype = "application/msx+toml"
version = 1

[project]
title = "Example"
midi = "score.mid"

[track.keys]
midi = 1
instrument = "instruments/keys.sfz"
bus = "music"

[bus.music]
gain = -2

[master]
gain = -3
```

This example assumes an instrument on SMF track 1. Check the actual file.
Required tables are project and track. Each track.* creates the track table.
Only project, track, bus, master, pattern, generator and harmony are supported
top-level tables. Unknown fields fail validation. Avoid legacy format headers,
embedded note lists and invented keys such as bpm, loop, endless or quantize.

## Resources and positions

- Optional project strings are title, artist, genre, album, description,
  copyright and midi. Use nonempty strings. Optional seed is an integer
  0–4294967295. Reserve bars for a generated project.
- IDs match `^[A-Za-z][A-Za-z0-9_-]*$` and are case-sensitive. Track and bus
  IDs must be unique across both namespaces. Reserve master. Pattern and
  harmony IDs have separate namespaces.
- Instrument tracks require project.midi, a MIDI track index in midi
  (0–65534, including the conductor if present) and an SFZ path in instrument.
  Optional channel is 0–15. Omit to accept all. For Type 0 use track 0 and
  channel filters where needed. For Type 1 inspect the actual conductor layout.
- Audio tracks use audio with a WAV path and optional start. Never combine this
  form with midi, channel or instrument. Start defaults to zero. Choose one
  form such as `{ ticks = 0 }`, `{ seconds = 0.25 }`, `{ milliseconds = 125 }`,
  `{ frames = 22050, sampleRate = 44100 }` or `{ bar = 2, beat = 1, tick = 0 }`.
  Bar and beat start at one. Beat defaults to 1 and tick to 0. Ticks and
  musical positions require MIDI. Use nonnegative integers except fractional
  seconds or milliseconds. Sample rate is a positive integer in Hz.
- Resolve project resources against the .msx directory. Resolve samples
  against their SFZ directory including any default_path. Match path case.
  Prefer forward slashes. Preserve related subdirectories during export.
- Use SMF Type 0 or 1 with PPQ 1–32767. Preserve equal-tick event order.
  Use MIDI keys 0–127, attack velocities 1–127 and matched releases.
  Use mono or stereo WAV, PCM 8/16/24/32 or float32. Inspect unsupported
  SFZ opcode warnings. A mapped key can still be silent at a given velocity.

## General MIDI fallback

- Set a General MIDI Program Change at tick zero on each authored instrument
  channel before its first note. Choose the closest GM sound to the SFZ
  instrument or sampled phrase. GM program tables often number patches 1–128,
  while MIDI encodes 0–127.
- Put GM drum events on channel 10 (encoded as 9) and use the standard GM
  percussion keys. When remapping an existing channel or key, update the
  affected MIDI events, MSX channel filters and SFZ mappings together. Preserve
  note timing, velocities and the intended libmsx sample playback.
- Program changes provide an approximate audition in external MIDI software.
  The MIDI bank imports in source order. The MSX project defines sample
  bindings, mix and generated section order. After retrofitting fallback
  metadata, verify MIDI events and libmsx playback independently.

## Mixing

Track and bus fields include name, gain (−120 to +24 dB), pan (−1 to 1),
mute, solo, bus, effect, send and automation. Gain and pan default to zero.
Mute and solo default to false. Omitted bus routes to master. Master accepts
name, gain, pan, mute, effect, automation and panLaw (0, −3, −4.5 or −6 dB).
Omit panLaw to inherit engine settings.

```toml
[[track.keys.send]]
bus = "echo"
gain = -12

[[bus.echo.effect]]
type = "delay"
time = 375
feedback = 0.25
mix = 1

[track.keys.automation]
pan = [{ ticks = 0, value = 0 }, { ticks = 960, value = 0.2 }]
```

Sends are post-fader, with distinct destinations different from the main
output. Keep routing acyclic including compressor sidechains. Effects run in
array order and accept optional boolean bypass. For additional effect types
and exact ranges consult the installed libmsx docs/formats.md or validator.
Avoid guessing unsupported parameters. Automation lanes gain and pan take
strictly increasing positions using either integer ticks or seconds throughout
each lane, a value in range and optional curve linear or step.
