# Pattern banks for continuous generation

## Establish the clock and boundaries

Use a host project.midi and 4/4 throughout every participating MIDI file.
The host owns tempo changes. Pattern-source tempo and metadata do not retime
the host. Preserve incompatible material as a fixed song or request a compatible
source when conversion would alter the requested music.

For each pattern record its ID, MIDI file, zero-based track, one-based startBar,
bars, destination track, channel filter and optional harmony ID. The source
interval in ticks is half-open.

```text
start = (startBar - 1) * 4 * sourcePPQ
stop  = start + bars * 4 * sourcePPQ
hostTick = (sourceTick - start) * hostPPQ / sourcePPQ
```

- In [pattern.ID], track is required (0–65534), startBar defaults to 1
  (1–1000000), bars is required (1–1024). Optional midi points to another
  SMF relative to the project. Every included event must convert to an
  integer host tick, including controllers and boundary releases. Prefer
  matching PPQ. Avoid rounding an incompatible event.
- A note held before the start is omitted. An attack at stop belongs to the
  next interval. Active notes end at the boundary. Sustain and bend reset
  when needed. Releases and one-shots may ring out. Verify pickups, long notes
  and controller initialization at every possible entry, including repeats.
- A silent interval represents a rest. Check for accidental silence caused by
  an empty slice, wrong track or channel. Keep intentional rests in their
  column so subsequent sections stay aligned.
- [generator.ID] must name an existing instrument track. It replaces that
  track's ordinary events. The destination midi index still references a real
  host track and determines ordering. Its channel filter applies to the source.
  Ungenerated tracks and WAV clips play once. A WAV needed on every pass must
  be mapped through an SFZ instrument and triggered by generated MIDI.
- project.bars sets the preview and default export length (1–1024, default 16).
  Live generation continues beyond it. The generator table enables this behavior.

## Build a compatibility matrix

[Example project](../assets/endless.msx) references existing Night Line assets.
Place a copy beside night-line.mid and the SFZ files in examples/night-line
or substitute the user's own verified paths, track numbers and intervals.
The template contains bindings only. Its section count and pitches are examples.

| One-based section | Source bars | Bass | Keys | Guide |
| --- | --- | --- | --- | --- |
| 1 | 5–8 | bassA | keysA | a |
| 2 | 9–12 | bassB | keysB | b |
| 3 | 13–16 | bassC | keysC | c |

Treat each column position in the generators' pattern arrays as one section.
Keep interdependent parts in the same shuffle group, with identical list
lengths, phrase lengths and effective changeEvery. Equal counts alone do not
prove compatibility. Compare harmony and phrase boundaries at every position.
For independent layers, check every reachable combination, including fills,
rests, unequal cycle lengths and the wrap to the next round. If only certain
transitions work, use a compatible subset or explicit ordered lists. Version 1
has no arbitrary transition graph.

## Choose one selection model per layer

- patterns is a nonempty array of existing pattern IDs. All entries and any fill
  in one layer have the same bars. Plain lists repeat in order.
- weights enables draws with replacement. Use one finite nonnegative number
  per entry and a positive finite sum. Zero disables a choice.
- shuffle is a shared nonempty string. Each position plays once per round.
  Adjacent rounds avoid a repeated position when possible. Two positions
  alternate. Distinct slots pointing to identical content can still sound alike.
  Shuffle excludes weights, fill and fillEvery. Optional minIntensity (0–1,
  default 0) requires shuffle. Below the threshold the layer rests.
- changeEvery holds a choice for a positive multiple of phrase bars, default
  one phrase. On non-shuffle layers supply fill and fillEvery together.
  The fill replaces the last phrase of each interval. fillEvery is a positive
  multiple of phrase bars. Selection advances on its original schedule.
- Optional cycle is a nonempty array of original, vary or rest strings.
  It advances every phrase, including holds and fills. Without a cycle, a
  variation table applies every phrase. Without variation, vary plays unchanged.
  Runtime cues and current intensity are host state. Do not serialize them.

## Harmony constraints

Assign harmony by ID on each guided pattern. In [harmony.ID] use chords alone,
root plus scale, or both. Roots use A–G with optional # or b. Scale names are
major, minor, dorian, mixolydian, harmonicMinor, majorPentatonic and minorPentatonic.
Chord suffixes are empty for major, m, dim, aug, sus2, sus4, 7, maj7, m7, m7b5,
9, maj9, m9 or 7b9. Slash chords are unsupported.

chords contains 1–1024 symbols, one per local bar. Its length divides pattern
bars. If a scale is specified every chord tone must fit it. Use chords alone
for a supplied chromatic progression. Guided members in the same shuffle slot
must allow identical pitch classes in each bar. Guides constrain new pitches.
They do not infer chords, correct existing notes, transpose whole phrases or
check SFZ coverage. Verify unguided layers separately.

## Optional [generator.ID.variation]

Only enable transformations requested by the brief. Source timing is preserved
when timing is omitted. A straight grid also requires aligned source attacks
and aligned response intervals if repeat is used.

| Key | Range and behavior |
| --- | --- |
| probability | 0–1, chance to keep a note, default 1 |
| protect | 1–127, original velocity threshold preserving presence and pitch only |
| velocity | 0–126, maximum attack velocity deviation |
| timing | 0–268435455 host ticks, maximum early or late shift |
| melody | 0–1, chance of another guided pitch within five semitones or a pitch from the same source channel and bar without a guide |
| octave | 0–1, chance of a one-octave displacement |
| low, high | Inclusive MIDI bounds 0–127 for new pitches, low ≤ high |
| repeat | 0–1, chance of a quieter response in an available gap |
| repeatTicks | 1–268435455 host ticks between attacks, default nearest sixteenth with minimum one tick |

Use integers except for probabilities. Deviations and optional chance controls
default to zero except probability. Pitch changes and responses require isolated
notes with no intervening events before release. Validate every possible new
pitch and velocity against the destination SFZ. Avoid repitching drum keys
unless the brief explicitly maps them that way.
