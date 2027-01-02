# Majiro (Tyranor-Next-Majiro)

The `majiro` platform uses the `majiro` core (`Tyranor-Next-Majiro`) and `retrom-runtime/majiro`
Target. Import a Windows Majiro Script Engine game directory or uncompressed STORE ZIP containing
its root-level `.arc` archives (`MajiroArcV1.000`, `MajiroArcV2.000`, or `MajiroArcV3.000`, such
as `scenario*.arc`, `data*.arc`, `fastdata*.arc`, `update*.arc`, `stream*.arc`, and `voice*.arc`)
or unpacked `start.mjo` (`MajiroObjV1.000` / `MajiroObjX1.000`) scripts (excluding `.retrom/` and
nested backup directories). The runtime recognizes Majiro projects structurally and verifies
bounded 16-byte Majiro archive/script headers when locators are available, without per-game
whitelists and without executing Windows binaries or DLLs.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O `SYNC_WORKER` Range
readers (`256 KiB` archive fetch policy) and persistent caching. Mounting indexes the project
file tree without downloading multi-gigabyte archives. Explicit preload populates the same
cache in bounded chunks, reports progress, and holds its lease until exit.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, module workers, WebGPU or
WebGL2 `OffscreenCanvas`, and WebAudio. Rendering outputs original game resolution
(`videoModes: ["original", "smooth"]`), and Majiro audio streams through WebAudio with
DirectSound-compatible volume/pan and passive loudness telemetry.

Runtime options:
- `textEncoding`: `auto` (default, per-script CP932/GBK detection), `cp932`, `gbk`, or `utf-8`.
- `overlayRoot` / `overlayFontPath` (optional safe paths): managed by verified `.retrom/launches/*.json` (`MAJIRO_RESOURCE_PATCH`) manifests.

External text translations (`retrom-vn-translation-v1`, ParaTranz, or MTool) compile to the
shared `RTXTTHK1` TextHook table and automatically yield when a static `overlayRoot` patch is
active.

## Input and saves

Keyboard, mouse, scroll-wheel backlog, and in-game menu controls follow the original engine.
Standard gamepad directions and the left stick drive the shared pointer; A clicks left and B
clicks right. Pause and exit release held controls.

Save semantics are `GAME_SAVE`: save progress in the game's native save slots
(`majiro_0001.sav`..`majiro_9999.sav`, `majiro_quick*.sav`, `majiro_last.sav`, or
`majiro_external.sav` with validated `MajiroSavV1.10x` header), synchronize native save files
(`majiro-save-files-v1-storage-v1`, max 128 MiB), and load from the game's menu after restoring
into a new launch. Global/system metadata (`majiro_system.mss`, `majiro_readmark.mss`,
`*_config.dat`) is deferred until a real slot save or session exit so normal reading never triggers
sync storms or overwrites pre-menu gameplay save thumbnails.

Source, builds, and dependency notices belong to the maintained
[`retrom-project/Tyranor-Next-Majiro`](https://github.com/retrom-project/Tyranor-Next-Majiro)
fork (AGPL-3.0-only). Development candidates remain separate from immutable release pins.
