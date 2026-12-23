# Verification

## Check the asset boundary

Use `await engine.validate({ file })` for diagnostics. Inspect valid, errors
and warnings. Loading checks references. Follow with song.preload() to exercise
WAV decoding. Inspect the first failing request in the deployed host, including
status, body, case and base URL. An HTML fallback with HTTP 200 is not a music
asset. Check CORS and HEAD support on remote servers. Test with only the
packaged files accessible.

## Diagnose silent playback

| Symptom | Check |
| --- | --- |
| Play rejects or never starts | Capture the rejection and transport.error. Check the gesture, context state, secure origin, AudioWorklet availability and CSP for the bundled worklet. |
| Clock advances, no sound | Measure live PCM after the worklet. Check mute, solo, master, automation, routing, MIDI channel, SFZ key and velocity, and intentional rests. A successful WAV export alone cannot verify live output. |
| PCM is nonzero but speakers are silent | Inspect the host graph, selected route, media volume and OS interruptions. In the repository playground compare Direct and Use media output. Media routing can add latency. |
| Doubled notes or leaks | Check duplicate listeners, stale scene loads, retained songs and held keys. Repeat scene entry, background return and teardown. |
| Taps feel late | Compare immediate and snapped monitoring. Check calibration units and event time origin. Measure on the target device and audio route. |

## Offline and automated checks

For Node, `await song.render({ file: 'mix.wav', sampleRate: 44100, bitDepth: 24 })`
writes through the provider and can overwrite an existing destination. Use a
fresh output path. WebProvider is read-only. Use
`const sample = await song.renderToBuffer()` and
`WavCodec.encode({ sample, bitDepth: 24 })` from libmsx for host-managed export.
A generated song renders its preview unless an explicit end is supplied.
Saving a project can overwrite shared MIDI. Use saveAs with a fresh .msx
destination before editing shared material.

For a known audible interval assert the expected frame count, finite PCM and
nonzero signal. With a fixed seed compare more than one block size. Exercise
pause, resume and disposal on the live backend separately. Test the production
build as well as the dev server. Report silent-sink, headless browser and
physical device results separately.
