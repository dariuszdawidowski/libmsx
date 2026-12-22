# Format support and limits

## TOML project format v1

UTF-8 TOML. MIDI owns notes, tempo and meter. SFZ owns sample mapping.
The project binds tracks and stores mix settings.

```toml
format = "libmsx"
version = 1

[project]
title = "Demo"
midi = "song.mid"

[track.kick]
midi = 1
channel = 9
instrument = "../bank/kick.sfz"
bus = "drums"

[track.ambience]
audio = "noise.wav"
start = { seconds = 0.125 }

[bus.drums]
gain = -2.0

[master]
panLaw = 0
gain = -3.0
```

Required tables are project and track. An empty track table is valid. Project
metadata fields title, artist, album, genre, description and copyright are optional
nonempty strings. Optional seed is an unsigned 32-bit integer used for region selection.
Writers always emit `format = "libmsx"` before `version = 1`. Readers accept
earlier v1 files without the marker and reject other format names.
Only version 1 is accepted. Unknown fields, including effects and quantization, fail
validation. Saving preserves data semantics, not comments or original formatting.

IDs match `[A-Za-z][A-Za-z0-9_-]*`, are case-sensitive and unique across
tracks and buses. The ID master is reserved. Bus destinations must exist and
routing must be acyclic. Omitting bus means master.

- Instrument tracks require project.midi, instrument (SFZ) and midi (zero-based
  track index 0..65534 including the conductor). Optional channel is 0..15.
  Omitting it accepts all channels. Multiple tracks can point to the same MIDI.
- Audio tracks require audio (WAV). Start defaults to zero. Use exactly one
  position form: `{ ticks = 0 }`, `{ seconds = 0.5 }`, `{ milliseconds = 12.5 }`,
  `{ frames = 22050, sampleRate = 44100 }` or `{ bar = 2, beat = 1, tick = 0 }`.
  Bar and beat start at one, beat defaults to one and tick to zero. Ticks and
  musical positions require MIDI. Units are nonnegative, integral except for
  seconds and milliseconds. Sample rate is a positive integer in Hz.
- Mix fields are optional. Name is a nonempty string, gain is −120..24 dB
  (default 0), pan is −1..1 (default 0), mute and solo are booleans (default
  false). Master accepts name, gain, pan, mute and panLaw.
- Optional master.panLaw sets per-channel center attenuation for mono sources.
  Accepted values are 0, −3, −4.5 and −6 dB. Omit it to use the engine default
  (−3 dB equal power). Stereo sources keep their original balance.

Relative resources resolve against the referring document. Absolute local paths
are supported in Node. Browser paths are URLs relative to the parent document.
Use a provider with access restrictions when reading untrusted projects.

## MIDI

Standard MIDI Files 0 and 1, PPQ 1..32767. Type 2 and SMPTE division are
unsupported. Tracks store absolute integer ticks in source order. The event array
contains channel, meta, SysEx and unknown meta events supported by midi-file.
Keep events ordered when editing directly. Note views pair equal channel/key events
FIFO. Unmatched events remain in the event array. Velocity-zero Note On is a
release. No automatic quantization occurs. A semantic save can change byte encoding.

Use midi.map to obtain a TempoMap snapshot for repeated time queries. Rebuild after
editing tempo or meter. time(position, { sampleRate: 44100 }) uses the same units
as project start. Physical time input snaps to the nearest MIDI tick, so returned
seconds and frames describe that tick. Default tempo is 120 BPM and meter 4/4.
A meter change starts a new bar, even after a partial bar. Beat boundaries must
be representable on the tick grid. Frame output rounds cumulative tick-microseconds
once. Event ordering at equal ticks follows the original track order.

## SFZ subset

SfzDocument parses control, global, group and region blocks, line and block
comments and multiple assignments per line. Each value must finish on its line.
Spaces and backslashes in sample names are supported. A control default_path is
relative to the SFZ. C4 = 60. The compiler expands key at its position in opcode
order, applies global then group then region assignments and indexes regions by
key. Unknown opcodes are preserved and reported. Unsupported headers, #include
and #define are rejected. Text comments and spacing are not preserved.

Compiled regions retain explicit numeric settings in values. Defaults used for
indexing are keys 0..127, center 60 and velocities 1..127. Supported data includes
volume (−144..24 dB), pan (−100..100), tune (±100 cents), transpose (±127
semitones), pitch_keytrack (±1200 cents/key), amp_veltrack (±100 percent),
amp_velcurve_0 through 127 (0..1, linearly interpolated), ampeg_delay, attack,
hold, decay and release (0..100 seconds), ampeg_sustain (0..100 percent),
offset, end, loop_start and loop_end (unsigned 32-bit frame indices), seq_length
and seq_position (1..100), lorand and hirand (0..1), group and off_by (unsigned
32-bit). Loop modes are no_loop, one_shot, loop_continuous and loop_sustain.
The sampler uses inclusive end and loop_end frames. It performs linear interpolation,
including across loop wraps, and defaults to no_loop. One-shot voices ignore note
releases. Continuous loops also repeat during release. Sustain loops exit on
release. Triggering a nonzero group immediately stops voices whose off_by matches
that group on the same instrument. Sequence counters advance per channel and key.
One random value per trigger selects every matching [lorand, hirand) interval.

Delay, attack, hold, decay and release are linear in amplitude and default to zero
seconds. Sustain defaults to 100%. The default velocity response is quadratic.
Explicit velocity curves override that shape. amp_veltrack blends with constant
gain, with negative values reversing the velocity axis. This is a supported subset
of SFZ, not a guarantee of matching another sampler's output.

## WAV

RIFF/WAVE PCM 8, 16, 24 and 32-bit and IEEE float 32-bit ('32f'), one or two
channels. AudioSample exposes sampleRate, bitDepth, frameCount and planar Float32
channels. Arbitrary ancillary chunks are not preserved. No compressed, extensible
or RF64 support. Integer export clips to the target range, without dithering.
Float32 cannot preserve every 32-bit integer exactly. Linear resampling lacks an
anti-aliasing filter. Files are decoded in memory, without streaming.
