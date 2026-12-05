# ShiinaRio (OpenShiina)

The `shiina` platform uses the `openshiina` core (`OpenShiina`) and `retrom-runtime/shiina` Target.
Import an installed Windows ShiinaRio game directory or STORE ZIP containing `RIO.INI` (matched
case-insensitively) together with its `.WAR` archives, executable (read as data for scheme/key
recovery; never executed), loose fonts, patch overlays, and movie files. The runtime recognizes
projects strictly by structure without game-title whitelists or per-game rules.

For an installation disc or installer archive, install the game first and import the installed game
directory, optionally repacked as a STORE ZIP. Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent
caching. Mounting indexes the project tree without downloading `.WAR` archives or movies into
memory. The worker reads game files through bounded Content I/O Range requests; explicit
`contentLoading: "PRELOAD"` fills and verifies the complete project in persistent cache before boot,
reports download progress, cancels cleanly on exit, and fails explicitly if full caching cannot
complete.

The browser runtime runs in a dedicated WebAssembly worker with an AudioWorklet output stage and
requires cross-origin isolation (`requiresThreads: true`).

## Options

- `textEncoding`: `"auto"` (default), `"cp932"`, `"gbk"`, `"big5"`, or `"utf8"`. `"auto"` detects
  script/UI encoding generically from binary headers, BOMs, and byte distributions; explicit values
  override encoding for games without unambiguous markers.
- `overlayRoot` / `overlayFontPath` (optional): verified resource overlays declared via
  `<projectRoot>.retrom/launches/<id>.json` (`SHIINA_RESOURCE_PATCH` v1, static resources under
  `<projectRoot>.retrom/patches/<id>/`) expose Original (`原版资源`) and Patched launch schemes
  without mutating base archives or executing Windows patch binaries. Inactive `.retrom/**` files
  are completely invisible, and patched saves isolate their checkpoint scope
  (`${contentDigest}:${overlayRoot}`) from original launches.

## Saves and input

Saves use `GAME_SAVE` (`openshiina-save-files-v1`, stored under one public Provider gzip layer as
`openshiina-save-files-v1-storage-v1`). The snapshot separates player progress slots under `slots/`
from global settings/read-pointer/continuation files under `global/`, rejecting duplicate relative
paths across both namespaces. Writable save storage starts empty on a fresh Launch and never leaks
pre-bundled read-only save files from the game archive.

Create normal or quick saves inside the game; once a player progress slot is written, the Host can
sync the full save snapshot and restore it before boot on a new Launch, then load from the game's
in-game LOAD / QLOAD menus. Settings and read-pointer flushes alone do not trigger spurious progress
saves or overwrite valid save screenshots.

Standard gamepad directions move the shared pointer cursor; A sends left click, B sends right click,
and LB slows pointer movement. Physical keyboard input stays independent, and pause, blur, and exit
release held inputs. In-game confirmation and text-entry dialogs render inside the game iframe
without browser native `alert`/`confirm`/`prompt`, leaving Host exit controls always accessible.
