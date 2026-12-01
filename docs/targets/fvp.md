# FAVORITE FVP

The `fvp` platform uses the `rfvp` core (`rfvp`) and `retrom-runtime/fvp` Target.
Import a Windows FAVORITE FVP game directory or STORE ZIP containing root-level
`.hcb` or patched `.bch` script binaries alongside its `.bin` resource archives
(`graph.bin`, `bgm.bin`, `se.bin`, `voice.bin`, etc.), loose asset overrides
(`graph/*`, `movie/*`), and optional bundled fonts. The runtime recognizes the
project without relying on game names and never executes Windows executables or DLLs.

For an installation disc or an archive of its contents, run the original installer
first and import the complete installed directory, optionally repacked as a STORE ZIP.
Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range
readers and persistent caching. Mounting indexes the project file tree without
downloading full `.bin` archives or `.mpg`/`.wmv` movies. Explicit preload fills
the same cache in bounded chunks, reports progress and holds its lease until exit.
A new launch reuses content identity across changing URLs. The worker transport
only forwards bounded Range reads; it owns no separate downloader or cache.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, `OffscreenCanvas`,
module workers and `AudioWorklet`. Core modules, Wasm and the default OFL font are
verified Provider assets. `textEncoding` selects `auto` (default), `cp932`, `gbk`,
or `utf8` for script/text decoding.

## Input and saves

Keyboard, mouse and wheel controls follow the original engine. Standard gamepad
directions and the left stick move the shared pointer; A clicks the left button and B
the right. Pause and exit release held controls. Engine confirmation and legacy
save/load dialogs render inside the canvas without browser native dialogs.

Save semantics are `GAME_SAVE`: save progress in the game's standard or quick-save
menus, synchronize the native files, then load from the game's menus after restoring
into a new launch. Native numbered slot binaries (`save/rfvp_s*.bin` or `save/s*.bin`)
enable capture; global-only state (`save/rfvp_global.bin`) alone does not. The worker
maintains a fresh user save overlay per launch, restores before VM boot, and
acknowledges only the exact revision persisted by the host.

Source, builds and dependency notices belong to the maintained
[`retrom-project/rfvp`](https://github.com/retrom-project/rfvp) fork.
Development candidates remain separate from immutable release pins. A catalog entry
does not promise compatibility with every FVP game or patch.
