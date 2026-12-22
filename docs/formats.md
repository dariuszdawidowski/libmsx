# Format support and limits

## TOML project format v1

The `.msx` project file contains UTF-8 TOML. MIDI owns notes, tempo and meter. SFZ owns sample mapping.
The project binds tracks and stores mix settings.

```toml
mimetype = "application/msx+toml"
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
Writers always emit `mimetype = "application/msx+toml"` before `version = 1`. Readers accept
earlier v1 files with `format = "libmsx"` or no marker. Unknown marker values
are rejected. The media type and the `+toml` suffix are project conventions
without IANA registration. The header does not configure HTTP responses.
Only version 1 is accepted. Unknown fields, including quantization, fail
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

## Sends and sidechains

Tracks and buses can send post-insert, post-fader stereo audio to additional
buses. Each destination must be distinct from the main output and other sends.
Send gain is −120..24 dB (default 0). Use fully wet effects on parallel returns.
An external compressor detector reads the current frame of a named track or
bus after its fader, including mute and automation. The detector adds no audio
to the compressed path. Missing endpoints, self-references and feedback cycles
across outputs, sends and detectors are rejected, including bypassed definitions.

```toml
[[track.snare.send]]
bus = "echo"
gain = -12

[[bus.echo.effect]]
type = "delay"
time = 375
feedback = 0.35
mix = 1

[[track.bass.effect]]
type = "compressor"
sidechain = "kick"
threshold = -24
ratio = 4
attack = 1
release = 150
```

## Automation

Each track, bus and master accepts an optional automation table. Gain is an
absolute level in dB (−120..24) and pan is absolute stereo balance (−1..1).
Each lane contains at least one point with strictly increasing nonnegative
times. Within a lane use either integer MIDI ticks (requires project.midi) or
seconds. Tick positions follow the tempo map. Points resolve to output frames
once at preparation. The last point on the same frame wins.

```toml
[track.piano.automation]
pan = [{ ticks = 0, value = -0.5 }, { ticks = 130560, value = 0.5 }]

[master.automation]
gain = [
  { seconds = 0, value = -12 },
  { seconds = 2, value = -3, curve = "step" },
  { seconds = 8, value = 0 },
]
```

Before the first point, the mixer uses its base value. The outgoing curve
defaults to `linear` in elapsed frames and parameter units (dB or pan).
`step` holds the value until the next point. The last value persists.
Automation never changes arrangement length. Live jumps reevaluate the lanes
at the destination. Insert parameters and send gains are static in v0.5.

## Insert effects

Use an ordered array of tables named `effect` on any track, bus or master.
The following example uses the same master settings as the benchmark.

```toml
[[master.effect]]
type = "equalizer"
frequency = 3500
gain = 0.8
q = 0.8

[[master.effect]]
type = "compressor"
threshold = -18
ratio = 2.5
attack = 25
release = 150
makeup = 3

[[master.effect]]
type = "saturation"
drive = 0.1

[[master.effect]]
type = "stereoWidth"
width = 1.15

[[master.effect]]
type = "softClipper"
gain = 3
ceiling = -1
knee = 3
```

Replace `[[master.effect]]` with `[[track.kick.effect]]` or `[[bus.drums.effect]]`
for a local insert. Every effect accepts `bypass = true` (default false). Type
is required. Other parameters are optional. Values in parentheses are defaults.

| Type | Parameters and ranges |
|---|---|
| gain | gain −120..24 dB (0) |
| panner | stereo balance pan −1..1 (0) |
| lowPass, highPass | frequency 10..96000 Hz (1000), q 0.1..20 (≈0.707) |
| limiter | ceiling −24..0 dBFS (−1), release 0..5000 ms (80) |
| bitcrusher | integer bits 2..24 (12), integer hold 1..256 frames (1) |
| delay | time 0.1..4000 ms (250), feedback 0..0.98 (0.3), mix 0..1 (0.25) |
| reverb | decay 0.1..12 seconds (1.2), mix 0..1 (0.2) |
| tapeWobble | depth 0..10 ms (1.5), frequency 0.05..10 Hz (0.6) |
| vinylNoise | level −120..0 dBFS (−48), crackle 0..100 impulses/s on average (4), integer seed 0..4294967295 (0) |
| compressor | optional sidechain ID, threshold −96..0 dBFS (−18), ratio 1..100 (3), attack 0..1000 ms (10), release 0..5000 ms (120), makeup −24..24 dB (0) |
| equalizer | frequency 10..96000 Hz (1000), gain −24..24 dB (0), q 0.1..20 (1) |
| saturation | drive 0..1 (0.25), zero is neutral |
| stereoWidth | width 0..2 (1), zero is mono, one preserves the input |
| softClipper | input gain −24..24 dB (0), ceiling −24..0 dBFS (−1), knee depth 0..24 dB below ceiling (3) |

Delay and reverb use a linear dry/wet blend. Delay rounds to the nearest
sample with a one-frame minimum. Reverb uses four parallel feedback combs per
channel with an approximate 60 dB decay time. Tape wobble uses a sinusoidally
modulated delay of one frame plus 0..twice the depth, with linear interpolation.
Depth zero bypasses modulation. Vinyl noise adds a continuous mono noise bed
with impulses up to eight times its amplitude, even during silence. Reset
restarts the seeded sequence. Bitcrusher quantizes amplitude and holds samples
without dithering or anti-alias filtering. The stereo-linked limiter reacts
immediately to sample peaks and releases exponentially. It is not a true-peak
limiter. Gain after the limiter can exceed its ceiling.

The equalizer and low/high-pass filters use one biquad per insert. Their frequency must be strictly
below half the rendering sample rate. The compressor links both channels using
the larger absolute input and a smoothed peak detector. Attack and release
are exponential time constants. Saturation is a symmetric, non-oversampled
waveshaper and may introduce aliasing. Stereo width scales the side component.
It cannot create stereo separation from mono. The clipper bends the signal
toward its sample ceiling. A zero knee clips directly. It does not measure
inter-sample peaks. Place it last with master gain at 0 dB for peak control.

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

## MIDI patterns and sequences

Pattern banks are optional in project v1. The project MIDI supplies the clock,
tempo changes and PPQ. Use 4/4 throughout all pattern sources and the host MIDI.
A missing time signature defaults to 4/4. Ordinary arrangements keep their
existing meter support.

```toml
mimetype = "application/msx+toml"
version = 1

[project]
midi = "clock.mid"
bars = 16
seed = 1994

[track.kick]
instrument = "kick.sfz"
midi = 0

[pattern.main]
midi = "../phrases/drums.mid"
track = 1
startBar = 1
bars = 2

[pattern.alt]
midi = "../phrases/drums.mid"
track = 1
startBar = 3
bars = 2

[pattern.ending]
midi = "../phrases/drums.mid"
track = 1
startBar = 5
bars = 2

[generator.kick]
patterns = ["main", "alt"]
weights = [4, 1]
changeEvery = 4
fill = "ending"
fillEvery = 8
```

- Pattern names use the track ID syntax in a separate namespace. The source
  MIDI path is relative to the project. Omit it to use project.midi. Track is
  a zero-based SMF index including the conductor. StartBar is one-based
  (1 through 1000000, default 1). Bars is an integer from 1 through 1024.
- The selected interval includes its start and excludes its end. Notes already
  held at the start are omitted. Active notes are released at the boundary.
  Sustain and pitch bend return to neutral if left active. Instrument releases
  and one-shots may ring into the next phrase. A silent interval is a rest.
  Source tempo and metadata do not change the host timeline. Cross-PPQ
  conversion requires every included event to land exactly on a host tick.
- A generator ID names an instrument track. Its sequence replaces that track's
  ordinary MIDI events. The existing track.midi must still be a valid host
  index and sets event ordering. Its optional channel filter still applies.
  Other tracks and WAV clips play once on their original timelines.
- Patterns is a nonempty ordered list. Without weights, the list repeats in
  order. Weights enable seeded draws with replacement. Supply one finite
  nonnegative number per entry with a finite positive sum. Zero disables a
  choice. All phrases in a layer, including the fill, must have equal length.
  Different layers can run at different lengths.
- Set `shuffle = "band"` on related layers to shuffle their lists together.
  The name is arbitrary. Each list position corresponds to one section.
  Group members require equal list lengths, phrase lengths and change intervals.
  Every position plays once per round and adjacent rounds never repeat the same
  position for lists longer than one. Two positions alternate. A pattern
  repeated at different positions (such as a rest) may still sound twice.
  Shuffle excludes weights and periodic fills on the same layer.
- ChangeEvery holds each choice for a whole number of bars, defaulting to
  one phrase. Fill and fillEvery are a pair. The fill replaces the last phrase
  of each interval. Both intervals must be positive multiples of the phrase
  length. A fill does not shift the underlying schedule.
- Project.bars is the preview and default export length, 1 through 1024 bars
  (default 16). It does not stop live generation. Project.seed is an optional
  unsigned 32-bit integer. Omit it and the engine seed for a new take on load.

### Phrase cycles and note variations

Optional in version 1. This two-bar pattern plays unchanged, takes two
different variations and then rests for two bars before the cycle repeats.

```toml
[generator.hihat]
patterns = ["hats"]
cycle = ["original", "vary", "vary", "rest"]

[generator.hihat.variation]
probability = 0.73
protect = 92
velocity = 13
timing = 290
repeat = 0.17
```

A nonempty cycle advances once per phrase, including fills and held choices.
A rest emits no events and still advances selection. Existing tails may ring.
Without a cycle, a variation table applies to every phrase. Without that table,
vary plays the original. Source MIDI is never edited or quantized.

| Field | Range and default | Meaning |
| --- | --- | --- |
| probability | 0–1, default 1 | Chance of keeping a note |
| protect | integer 1–127, off by default | At or above this source velocity, keep the note and pitch. Timing, velocity and responses still apply |
| velocity | integer 0–126, default 0 | Maximum velocity change either way, clamped to 1–127 |
| timing | integer 0–268435455, default 0 | Maximum shift either way in ticks, constrained by adjacent events and bar boundaries. Duration stays fixed |
| melody | 0–1, default 0 | Chance to choose a nearby harmony tone, or borrow a pitch from the same channel and bar without a harmony guide |
| octave | 0–1, default 0 | Chance of a one-octave shift after pitch selection |
| low, high | integers 0–127, defaults 0 and 127 | Inclusive limits for new pitches, low ≤ high. Original pitches are never clamped |
| repeat | 0–1, default 0 | Chance of a response at 55% velocity and half duration if the gap permits |
| repeatTicks | integer 1–268435455, default nearest sixteenth note, minimum 1 tick | Distance between the two attacks |

Pitch changes and responses require an isolated note with no intervening events
before release. Responses must start in the same bar. The generator does not
inspect SFZ key maps or infer chords. Choose bounds that suit the instrument.

### Harmony

An optional named guide in project version 1. Reference it from each pitched
pattern that should use the progression. Percussion can omit the reference.

```toml
[harmony.verse]
root = "C"
scale = "minor"
chords = ["Cm9", "Fm7", "Abmaj7", "Gm7"]

[pattern.bassVerse]
track = 4
bars = 4
harmony = "verse"

[generator.bass]
patterns = ["bassVerse"]
variation = { melody = 0.35, protect = 96, low = 24, high = 49 }
```

- Supply a root and scale, chords alone, or both. Roots use A through G and
  an optional single sharp (#) or flat (b). Scale names are major, minor
  (natural), dorian, mixolydian, harmonicMinor, majorPentatonic and minorPentatonic.
- Chord symbols use a root followed by no suffix for major, or one of
  `m`, `dim`, `aug`, `sus2`, `sus4`, `7`, `maj7`, `m7`, `m7b5`, `9`, `maj9`,
  `m9`, `7b9`. Slash chords and inversions are unsupported.
- Each symbol covers one 4/4 bar. The list has 1–1024 entries and repeats
  from the pattern start. Its length must divide the pattern length. When a
  scale is present every chord tone must belong to it. Omit the scale for
  borrowed chords or chromatic progressions.
- Within one shuffle group, guided patterns at the same list position must
  agree on the set of allowed pitch classes in every bar. Enharmonic spellings
  are equivalent. Unguided layers are exempt. Independent generators are
  not checked against each other.
- The melody control selects a different chord tone within five semitones of
  the original attack, or a scale tone when no chord is specified. The
  optional octave step follows and only shifts allowed tones. Both respect
  low and high. Unavailable changes are skipped. Protected pitches, source
  passing tones left unchanged and held notes can sound outside the guide.
  Guides do not rewrite the MIDI, detect chords or synthesize accompaniment.

### Adaptive layers

Version 1 accepts an optional minIntensity on shuffle generators.

```toml
[generator.reed]
shuffle = "band"
patterns = ["rest", "reedHook"]
minIntensity = 0.75
```

Both the threshold and the session intensity range from 0 to 1 inclusive.
The threshold defaults to 0 and the initial intensity is 1. Below threshold,
a layer emits no new phrase events. Existing releases and effects can ring
out. Selection and cycles keep advancing. At equality the layer participates
normally. A gate does not override an authored rest. Independent generators,
audio tracks and live pad hits are unaffected.

[Session cues](api.md#adaptive-playback) switch all members together on phrase
boundaries, even when changeEvery holds an automatic choice for several phrases.
There is no automatic tempo change, crossfade or reset of the effects chain.
