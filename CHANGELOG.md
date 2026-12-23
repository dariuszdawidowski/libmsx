# Changelog

## 1.0.0 (unreleased)

- Made Night Line the default monitor project, with a straight 96 BPM arrangement,
  a dub mix and an adaptive radio version sharing one portable sample bank.

- Stabilized all 11 ESM entry points and added explicit engine, project creation,
  validation, WAV render and phrase types. The project schema remains version 1.
- MusicEngine.create accepts a session seed. Explicit seeds now also apply to
  ordinary MIDI sessions. Invalid creation options reject the returned promise.
- Included a standalone four-bar drum project generator and release checks for
  strict NodeNext and Bundler consumers, Vite, offline audio and package contents.
- Retained the 0.9 runtime exports. Node live playback still uses an optional peer.

## 0.9.0

- Added Song.adapt and Song.clearCues, group section overrides and intensity
  thresholds. Live playback, seeking, phrase inspection and new exports share
  the session timeline.
- Added section and intensity controls to Endless radio and a browser DSP
  benchmark that runs without opening an audio device.

## 0.8.0

- Added optional shared harmony definitions to v1 projects. Scale and chord
  constraints guide new pitches and catch conflicting shuffle arrangements.
- Added pitches, compileHarmony and per-bar chord inspection through Song.phrase
  and Generator.perform. Endless radio now displays the current chord.

## 0.7.0

- Added phrase cycles, protected accents, probabilistic notes, timing and velocity
  variation, local pitch choices, octave shifts and quiet responses.
- Added Generator.perform and Song.variations for reproducible comparisons
  in live sessions, MIDI and audio exports. The playground accepts a fixed radio seed.

- Added synchronized shuffle groups and six contrasting sections in Endless radio,
  including three new MIDI themes, reed and pad parts.

## 0.6.0

- Added optional pattern banks and per-track sequences to project format v1.
- Added the libmsx/generator entry point, seeded phrase selection, weighted
  choices, periodic fills and finite Type 1 MIDI export.
- Merged bounded pattern cursors with the existing live and offline scheduler.
- Added the Endless radio example and playground phrase display.

## 0.5.1

- Pinned standalone SFZ samples until instrument disposal and released empty
  key queues on note-off.

## 0.5.0

- Added gain, panner, low-pass and high-pass filters, limiter, bitcrusher,
  delay, reverb, tape wobble and seeded vinyl noise.
- Added post-fader sends, wet return solo, external compressor detectors
  and cycle validation across the complete routing graph.
- Added frame-accurate gain and pan automation with step and linear segments.
- Added an alternate Dub mix for the optional Off Center session and automated
  fader displays in the playground. Project format remains v1.

## 0.4.0

- Adopted `.msx` and `mimetype = "application/msx+toml"` for project format v1. Older TOML projects remain readable.
- Added range-based note editing, transpose, shift, partial quantization,
  swing, seeded humanization and reusable timing grooves.
- Added optional grid scheduling for live percussion and a playground grid selector.
- Added aligned WAV stem export with named groups and explicit shared insert handling.
- Refreshed the transport tempo map from the prepared arrangement.

## 0.3.0

- Added shared AudioWorklet output for browsers and optional Node playback.
- Added transport controls, frame-accurate loops, MIDI state reconstruction,
  live mixer changes, SFZ pads and standalone instruments.
- Added audible time estimates, input calibration and a live playground session.
- Added Node and browser audio checks and a command-line playback example.

## 0.2.1

- Added zero-lookahead compressor, saturation, soft clipper, stereo width
  and peaking EQ with per-insert and global bypass and latency reporting.
- Added a Node DSP benchmark and cached wet/dry WAV previews in the playground.

- Added configurable mono pan law for the engine, project master and offline renders.

## 0.2.0

- Added sample-accurate MIDI scheduling, a polyphonic SFZ sampler, pitched
  sample playback, envelopes, loops, sustain, choke groups and seeded variations.
- Added stereo mixing, bus routing, mute, solo, gain, balance and block meters.
- Added block processing, offline stereo PCM and WAV export, selection and ranges.
- Added a browser worker for offline rendering, WAV preview and download.

## 0.1.0

- Added ESM data modules, strict TypeScript declarations and Vite inspector.
- Added project v1 validation, file providers, MIDI timing, SFZ region compilation,
  WAV editing and a shared sample cache.
- Added synthetic tests and optional Off Center regressions.
