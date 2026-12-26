---
name: libmsx-format
description: Author, convert, inspect or repair libmsx .msx v1 TOML projects and their MIDI, SFZ and WAV references. Use to prepare compatible pattern banks, synchronized sections and harmony guides for endless generation. Musical direction comes from the user's brief or another skill. Excludes general music composition and application integration.
metadata:
  version: "1.0.0"
  author: Dariusz Dawidowski
---

# libmsx format

Translate the supplied musical material and intent into a valid, portable
libmsx project. Preserve the requested style, structure, timing and dynamics.
This skill specifies representation and compatibility. It supplies no default
genre, tempo, groove, key, chord progression or instrumentation.

## Choose the deliverable

- For a fixed arrangement, read [Project v1](references/project.md). Preserve
  the linear MIDI timeline. Omit generators and project.bars.
- For endless generation, also read [Pattern banks](references/endless.md).
  Plan the source intervals and compatible combinations before writing TOML.
  A fixed song and an endless variant can share all their underlying files.
- For repair, locate the failing field or resource and preserve unrelated
  data, comments and intentional rests. Avoid rewriting an entire document
  just to change a binding. The library serializer drops comments.
- For an existing project's runtime integration, use libmsx-integration when
  available. Keep UI events, gameplay triggers and session cues outside .msx.

## Work from evidence

Inventory the actual MIDI tracks, channels, PPQ, meter and note ranges. Inspect
SFZ key and velocity coverage, sample paths and any shared assets. Keep notes
and the clock in MIDI, sample mappings in SFZ, audio in WAV, and bindings,
mix settings and pattern selection in UTF-8 TOML. Use relative paths for
portable bundles. Never quantize, transpose, humanize or add random timing
solely to satisfy the format.

For MIDI you author or export, include [General MIDI fallback programs](references/project.md#general-midi-fallback) so the score can be auditioned in a standalone MIDI editor.

If inputs are missing, distinguish a schema example from a playable project.
Identify unresolved files and bindings. If only a text response is possible,
provide the requested TOML and a separate resource manifest when useful.
Do not invent valid-looking paths and claim the project was tested.

## Check the result

Use [Validation](references/validation.md) for static checks and executable
verification. Report the entry file, dependencies, measured or assumed timing,
and any unresolved compatibility issues. For endless projects include the
one-based section order, group names and preview length. Separate structural
validation, decoded resources, generated events, rendered audio and listening
tests in the report. Only claim checks actually performed.
