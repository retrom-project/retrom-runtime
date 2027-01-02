# NeXAS (OpenNeXAS)

The `nexas` platform uses the `opennexas` core (`OpenNeXAS`) and `retrom-runtime/nexas` Target.
Import an installed Windows GIGA / NeXAS game directory or STORE ZIP containing its `.pac` archives
(such as `Script.pac`, `Config.pac`, `System.pac`, `Visual.pac`, `Stand.pac`, `Bgm.pac`, `Se.pac`,
`Voice.pac`, and optional `Update*.pac` / `Data/*.pac` archives) or unpacked `Script/*.bin` +
`System.dat` layout, together with any movie files and loose resources. The runtime recognizes
projects strictly by structure and bounded 16-byte PAC header inspection without game-title
whitelists or per-game rules.

For an installation disc or installer archive, install the game first and import the installed game
directory, optionally repacked as a STORE ZIP. Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent
caching. Mounting indexes the project tree without downloading `.pac` archives or movies into
memory. The worker reads game files through bounded Content I/O Range requests (256 KiB archive
windows); explicit `contentLoading: "PRELOAD"` fills and verifies the complete project in persistent
cache before boot, reports download progress, cancels cleanly on exit, and fails explicitly if full
caching cannot complete.

The browser runtime runs in a dedicated WebAssembly worker with an AudioWorklet output stage,
renders via a 2D OffscreenCanvas compositor, and requires cross-origin isolation
(`requiresThreads: true`). Video scaling exposes `original` and `smooth` modes.

## Options

- `textEncoding`: `"auto"` (default), `"cp932"`, `"gbk"`, `"big5"`, or `"utf8"`. `"auto"` detects
  script/UI encoding generically from binary headers, BOMs, and byte distributions; explicit values
  override encoding for games without unambiguous markers.
- `overlayRoot` / `overlayFontPath` (optional): verified resource overlays declared via
  `<projectRoot>.retrom/launches/<id>.json` (`NEXAS_RESOURCE_PATCH` v1, static resources under
  `<projectRoot>.retrom/patches/<id>/`) expose Original (`原版资源`) and Patched launch schemes
  without mutating base archives or executing Windows patch binaries. Inactive `.retrom/**` files
  are completely invisible, and patched saves isolate their checkpoint scope
  (`${contentDigest}:${overlayRoot}`) from original launches.
- `translation` (optional): standard Retrom VN translation document compiled to `RTXTTHK1` and
  forwarded to the core as an in-memory text hook when no resource `overlayRoot` is active.

## Saves and input

Saves use `GAME_SAVE` (`nexas-save-files-v1`, stored under one public Provider gzip layer as
`nexas-save-files-v1-storage-v1`). The snapshot separates player progress slots under `slots/`
(such as `slots/quick.json`, `slots/save01.json`..`slots/save99.json` and companion `.png`
thumbnails) from global state/settings/autosaves under `global/` (`global/global.json`,
`global/settings.json`, `global/save100.json`..`global/save119.json`), rejecting duplicate relative
paths across both namespaces. Writable save storage starts empty on a fresh Launch and never leaks
pre-bundled read-only save files from the game archive.

Create normal or quick saves inside the game; once a player progress slot is written, the Host can
sync the full save snapshot and restore it before boot on a new Launch, then load from the game's
in-game LOAD / QLOAD menus. Settings and read-pointer flushes alone do not trigger spurious progress
saves or overwrite valid save screenshots.

Standard gamepad directions move the shared pointer cursor; A sends left click, B sends right click,
and LB slows pointer movement. Physical keyboard input stays independent, and pause, blur, and exit
release held inputs.
