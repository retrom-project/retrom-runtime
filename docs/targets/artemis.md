# Artemis Engine (`artemis`)

- **Platform**: `artemis` (`Artemis Engine`)
- **Core**: `artemis` (`Artemis Engine (art3m1s-core)`)
- **Provider**: `retrom-runtime`
- **Adapter ABI**: `artemis-host-v1`
- **Upstream core**: `https://github.com/Alphaly2K/art3m1s-core` (`host-abi-v2`)

## Content layout

- Supports standard Artemis projects with one or more root `.pfs` / `.pfs.<digits>` archives (PF2, PF6, PF8, independent patch volumes, raw split-volume continuations, and loose override files) as well as extracted directory projects containing `system.ini` at the project root.
- Stored in Retrom using `ZIP_STORE` layout and mounted via shared `ON_DEMAND_AND_PRELOAD` Content I/O with bounded Range reads (`IndexedProjectContent`).

## Capabilities

- **Rendering**: WebGL2 ARFP v1 renderer supporting sprites, crossfade and rule transitions, offscreen composite groups, E-mote meshes/materials/stencil masks, and GLSL ES 1.00 / ES 3.00 fragment effects (`[lyshader]`).
- **Audio**: WebAudio mixer with BGM/SE/voice/video channel volumes, A-B looping, fades, stereo panning, and crossfade.
- **Video**: Native `<video playsInline>` playback for browser-compatible MP4/WebM plus import-time normalization (`artemis-media`) that transcodes legacy WMV/ASF (including `movie/*.dat`), Ogg Theora (`.ogv`, including `.pfs`-embedded effect/mask layers), and MPEG/AVI videos into H.264+AAC MP4 sidecars under `_retrom/artemis-media/` with `provenance.json` while retaining all original files unchanged.
- **Input**: Mouse pointer, touch, mouse wheel, keyboard, and standard gamepad cursor navigation (`installGamepadCursor`).
- **Checkpoints (`GAME_SAVE`)**: Native save namespace (`artemis-save-files-v1`) exporting numbered/auto save slots, thumbnails, and global/read-history files only after real slot progress is written.
