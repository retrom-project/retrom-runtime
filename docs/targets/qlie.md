# QLIE (CrySirror)

The `qlie` platform uses the `qlie` core (`CrySirror`) and `retrom-runtime/qlie` Target.
Import a Windows QLIE game directory or uncompressed STORE ZIP containing its `*.pack`
archives directly under the project root or `GameData/` (case-insensitive, `FilePackVer1.0`
through `FilePackVer3.1`, excluding `UnInstallData.pack` and `.retrom/`). The runtime
recognizes QLIE projects structurally and verifies the 28-byte `FilePackVer` footer when
bounded archive locators are available, without per-game whitelists and without executing
Windows binaries or DLLs.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O `SYNC_WORKER` Range
readers (`256 KiB` archive fetch policy) and persistent caching. Mounting indexes the project
file tree without downloading multi-gigabyte `.pack` archives. Explicit preload populates the
same cache in bounded chunks, reports progress, and holds its lease until exit.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, module workers, WebGPU or
WebGL2 `OffscreenCanvas`, and `AudioWorklet`. Rendering outputs original game resolution
(`videoModes: ["original", "smooth"]`), and QLIE audio streams to `AudioWorklet`.

Runtime options:
- `textEncoding`: `auto` (default), `sjis`, `gbk`, or `utf8`.
- `gbkWrappers` (optional boolean): enable CP932-delimited GBK wrapper decoding for mixed-encoding patches.
- `relaxedRuby` (optional boolean): enable relaxed ruby annotation parsing for translated scripts.
- `overlayRoot` / `overlayFontPath` (optional safe paths): managed by verified `.retrom/launches/*.json` (`QLIE_RESOURCE_PATCH`) manifests.

## Input and saves

Keyboard, mouse, scroll-wheel backlog, and in-game menu controls follow the original engine.
Standard gamepad directions and the left stick drive the shared pointer; A clicks left and
B clicks right. Pause and exit release held controls.

Save semantics are `GAME_SAVE`: save progress in the game's standard or quick save slots
(`IMOSAVE110` payload), synchronize native save files (`qlie-save-files-v1-storage-v1`, max
128 MiB), and load from the game's menu after restoring into a new launch. Global/system-only
writes (`SystemData.dat`, `Config.txt`, `Registry.json`) alone do not trigger progress saves
or overwrite existing gameplay screenshots.

Source, builds, and dependency notices belong to the maintained
[`retrom-project/CrySirror`](https://github.com/retrom-project/CrySirror) fork.
Development candidates remain separate from immutable release pins.
