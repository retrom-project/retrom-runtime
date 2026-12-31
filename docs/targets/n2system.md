# N2System (CrySirror)

The `n2system` platform uses the `n2system` core (`CrySirror`) and `retrom-runtime/n2system`
Target. Import a Windows Nitroplus N2System game directory or uncompressed STORE ZIP containing
its root-level bank archives (`*.npa`, `*.npk`, or `*.pak`, such as `nss.npa`, `system.npa`,
`cg.npa`, `sound.npa`, and `voice.npa`) or unpacked `nss/*.nss` / `nss/*.nsb` scripts paired
with `system/system.ini`, `system.ini`, `cg/`, `sound/`, or `voice/` resources (excluding
`.retrom/`). The runtime recognizes N2System projects structurally and verifies bounded 16-byte
Nitroplus archive headers when archive locators are available, without per-game whitelists and
without executing Windows binaries or DLLs.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O `SYNC_WORKER` Range
readers (`256 KiB` archive fetch policy) and persistent caching. Mounting indexes the project
file tree without downloading multi-gigabyte archives. Explicit preload populates the same
cache in bounded chunks, reports progress, and holds its lease until exit.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, module workers, WebGPU or
WebGL2 `OffscreenCanvas`, and `AudioWorklet`. Rendering outputs original game resolution
(`videoModes: ["original", "smooth"]`), and N2System audio streams to `AudioWorklet`.

Runtime options:
- `textEncoding`: `auto` (default), `sjis`, `gbk`, or `utf8`.
- `overlayRoot` / `overlayFontPath` (optional safe paths): managed by verified `.retrom/launches/*.json` (`N2SYSTEM_RESOURCE_PATCH`) manifests.

External text translations (`retrom-vn-translation-v1`, ParaTranz, or MTool) compile to the
shared `RTXTTHK1` TextHook table and automatically pause when a static `overlayRoot` patch is
active.

## Input and saves

Keyboard, mouse, scroll-wheel backlog, and in-game menu controls follow the original engine.
Standard gamepad directions and the left stick drive the shared pointer; A clicks left and B
clicks right. Pause and exit release held controls.

Save semantics are `GAME_SAVE`: save progress in the game's numbered slots
(`n2system-v1/slots/0001.json` through `n2system-v1/slots/9998.json` with validated
`"format": "n2system-slot"`, `"schema": 1`, and matching `slot`), synchronize native save files
(`n2system-save-files-v1-storage-v1`, max 128 MiB), and load from the game's menu after
restoring into a new launch. Transient auto-suspend/back-select saves
(`n2system-v1/slots/9999.json`), slot thumbnails (`thum.npf`), global/common writes
(`n2system-v1/common.json`, `common/val.npf`), and script `WriteFile` paths do not count as
progress saves or overwrite existing gameplay screenshots.

Source, builds, and dependency notices belong to the maintained
[`retrom-project/CrySirror`](https://github.com/retrom-project/CrySirror) fork.
Development candidates remain separate from immutable release pins.
