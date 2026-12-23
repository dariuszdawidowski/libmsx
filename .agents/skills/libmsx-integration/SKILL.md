---
name: libmsx-integration
description: Integrate libmsx into a game or application using JavaScript or TypeScript. Use for host setup, loading existing .msx projects, live music, drum pads, rhythm scoring, adaptive playback, offline rendering and troubleshooting in Node.js, browsers, Electron or Capacitor. Excludes composing songs and authoring new generator banks.
metadata:
  version: "1.0.0"
  author: Dariusz Dawidowski
---

# libmsx integration

Connect an existing music project to the host. Keep game rules, scene transitions,
scoring, input bindings and device policies in the application. Preserve the
authored MIDI, SFZ and project settings unless editing them is part of the task.

## Inspect the host

- Find the package manifest, runtime entry point, asset pipeline, audio manager,
  user gesture handlers and scene teardown. Reuse the host's ownership model.
  When multiple scenes share playback, keep libmsx calls in one host adapter.
- Check the installed version, public declarations and package docs/api.md.
  The 1.0.0 development build may come from a workspace or local archive.
  Respect the lockfile. Build a linked source checkout before consuming it.
  Use public ESM imports from `libmsx` or exported subpaths like `libmsx/midi`.
- Inspect the chosen .msx file for actual track IDs, MIDI channels, SFZ mappings,
  buses and shuffle groups. Names such as kick and band are examples.

## Choose a runtime

| Host | Integration |
| --- | --- |
| Browser, Vite, Capacitor or Electron renderer | Serve the project folder from reachable URLs. Resolve the entry URL against the deployed base, including subdirectories. Start audio in a gesture. |
| Node.js 22.12+ | Use filesystem paths. Install the matching optional node-web-audio-api peer for live output. Offline rendering needs no device or live peer. |
| Virtual storage | Pass a ResourceProvider to MusicEngine. Resolve each reference against the file containing it, including samples relative to SFZ files. |
| Existing mixer | If supported by the installed version, use the WebAudioBackend destination hook. Return a connected node from the supplied context. For a host-owned device consider the AudioBackend interface. |

Package the entire dependency tree, including secondary pattern MIDI files.
Preserve case and relative paths. Bundlers may copy .msx without discovering
files referenced inside it. Check the actual built app. Avoid enabling Electron
Node integration just to read assets.

## Own the session

1. Reuse one MusicEngine across sessions that share samples and a device.
   Load with `await engine.load({ file })`. Preload before interactive play
   when memory permits. Dispose stale loads that finish after a scene change.
2. On the web call song.play() or song.prepare() directly from a gesture
   after loading. Await readiness before triggering pads. Play resolves on
   startup. Subscribe to song.transport.on for completion and errors.
3. Drive visuals from song.transport.audible. PCM frames advance playback.
   Avoid advancing music with game ticks, animation callbacks or timers.
4. Respect user pauses on background return. Allow a fresh gesture when
   required. Unsubscribe listeners, release held keys and await song disposal
   on unload. Dispose the shared engine only when its owner shuts down.

For typed examples, pad timing and adaptive playback, read
[Host playback](references/host-playback.md). For packaging checks, silent
playback and exports, read [Verification](references/verification.md).

## Verify the change

Exercise the affected host flow. Check real signal for playback changes.
Verify that leaving and reopening a scene does not double playback or input.
Report the tested runtime, assets, remaining host setup and any unverified
hardware behavior.
