# Project Overview

A TypeScript music library for Node.js 22.12+ and modern browsers using ESM.
A library sequences MIDI, plays SFZ voices into stereo PCM, mixes audio
tracks and buses, applies [insert effects](docs/formats.md#insert-effects) and renders offline WAV. No audio device is required.
# Syntax Formatting

-  Use **2 spaces** for indentation, **single quotes** for strings.
- Do **not** use **semicolons**.
- Use trailing commas in multi-line objects/arrays but don't force fixed line length - long lines are fine for a single line instruction.
- Document TypeScript code in English using TSDoc-compatible `/** ... */` comments on exported classes, interfaces, functions, public methods, and properties whose contracts are not obvious. Describe purpose, behaviour, side effects, units, defaults, and important constraints.
- Explain non-obvious algorithms, lifecycle requirements, and design decisions with concise comments. Avoid comments that merely restate straightforward code.
# File Naming

- Use lowercase hyphen-separated slugs (`kebab-case`) for new project filenames. Preserve tool-required names such as `AGENTS.md`, `README.md`, `package.json` and `SKILL.md`; do not rename unrelated existing files as part of routine work.
