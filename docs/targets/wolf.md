# WOLF RPG Editor (`wolf-web`)

The `wolf` platform uses the `wolf_web` core (`WOLF RPG Editor (wolf-web)`) and `retrom-runtime/wolf` Target.
Import an installed Windows WOLF RPG Editor 2.x or 3.x game directory or STORE ZIP containing one of the standard
engine layouts (matched case-insensitively, optionally wrapped in a single top-level directory):

- Single archive: `Data.wolf` (alongside optional `Game.exe` / `GamePro.exe`, `Game.ini`, and loose fonts such as `.ttf`, `.ttc`, `.otf`, or `.ttf.wolfx`).
- Split archives: `Data/BasicData.wolf` together with companion `Data/*.wolf` archives and optional loose assets.
- Loose data tree: `Data/BasicData/Game.dat` or `BasicData/Game.dat` together with `MapData/`, companion `BasicData/*.dat` files, `Data/*.wolf`, or `Game.exe` / `GamePro.exe`.

The runtime recognizes projects strictly by directory structure without game-title whitelists, hashes, or per-game branches. Windows executables (`Game.exe` / `GamePro.exe`) are never executed.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent caching. Mounting indexes the project tree without downloading `Data.wolf`, `Data/*.wolf`, loose fonts, or executables into memory. The worker reads game files through bounded Content I/O Range requests (`SYNC_WORKER` channels and SharedArrayBuffer fallback); explicit `contentLoading: "PRELOAD"` fills and verifies the complete project in persistent cache before boot, reports download progress (`LOAD_PROGRESS`), cancels cleanly on exit, and fails explicitly if full caching cannot complete.

The browser runtime runs in a dedicated WebAssembly worker with `OffscreenCanvas` (WebGPU / WebGL2 / software 2D fallback) and an `AudioWorklet` output stage, and requires cross-origin isolation (`requiresThreads: true`). General MIDI synthesis uses the bundled `soundfont.sf2` (`TimGM6mb.sf2`), which is lazily fetched and SHA-256-verified via Retrom Content I/O only on the first `.mid`/`.midi` track so non-MIDI games incur zero SoundFont downloads at startup.

## Options

- `textEncoding`: `"auto"` (default), `"shift-jis"`, `"gbk"`, `"big5"`, or `"utf-8"`. `"auto"` detects encoding generically from binary headers and byte distributions; explicit values override encoding for games or translations without unambiguous markers.
- `overlayRoot` / `overlayFontPath` (optional): verified resource overlays declared via `<projectRoot>.retrom/launches/<id>.json` (`WOLF_RESOURCE_PATCH` v1, static resources under `<projectRoot>.retrom/patches/<id>/`) expose Original (`原版资源`) and Patched launch schemes without mutating base archives or executing Windows patch binaries. Inactive `.retrom/**` files are completely invisible, and patched saves isolate their checkpoint scope (`${contentDigest}:${overlayRoot}`) from original launches.

## Saves and input

Saves use `GAME_SAVE` (`wolf-save-files-v1`, stored under one public Provider gzip layer as `wolf-save-files-v1-storage-v1`). The virtual `Save/` store holds uncompressed canonical JSON snapshots (up to 64 MiB decoded / 128 MiB serialized) while rejecting protected `BasicData/` and `.project` paths. Writable save storage starts empty on a fresh Launch and never mutates read-only game archives.

Create saves inside the game; once a progress slot (`SaveData<N>.sav`, slot 0 `SaveData`, custom `.sav`, or numbered/quick/auto `.dat` — excluding settings-only files such as `CommonData.sav`, `Game.ini`, or `System.sav`) is written, the Host syncs the full save snapshot and restores it before boot on a new Launch, then loads through the game's native LOAD menu.

Standard gamepads connect directly through `wolf.mjs`'s single-button single-target Standard Gamepad mapping (D-pad and left stick for directions, A for confirm, B for cancel, plus face/shoulder/menu buttons) without dual pointer or keyboard emulation. Physical keyboard and pointer inputs remain independent, and pause, blur, and exit release all held inputs. In-game text-entry dialogs render inside the game iframe without browser native `prompt`, keeping Host exit controls always accessible.
