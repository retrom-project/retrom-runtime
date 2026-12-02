# SystemNNN

The `systemnnn` platform uses the `systemnnn` core (`SystemNNN-Emberfall`) and `retrom-runtime/systemnnn` Target.
Import a Windows SystemNNN game directory or STORE ZIP containing its `spt/sys.spt` entry script,
`init/` (`.xtx`) or `init2/` (`.fxf`) configuration files, and `dwq/` / `wgq/` / `vaw/` / `wav/` resource
archives or loose files. The runtime recognizes the project generically without relying on game names.
Keep accompanying Windows executables intact: the core inspects executable metadata read-only to derive
PC save layouts (`emberfall-system.cfg`), and never executes Windows binaries or DLLs.

For an installation disc or an archive of its contents, run the original installer
first and import the complete installed directory, optionally repacked as a STORE ZIP.
Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range
readers and persistent caching. Mounting indexes the project file tree without
downloading full `.gpk` archives, voice packs or movies. Explicit preload fills the
same cache in bounded chunks, reports progress and holds its lease until exit. A new
launch reuses content identity across changing URLs. The worker VFS forwards bounded
Range reads through the shared reader without running a separate downloader.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, `OffscreenCanvas`,
module workers and `AudioWorklet`. Core modules, Wasm and the default OFL font are
verified Provider assets. `textEncoding` selects `auto` (default), `cp932`, `gbk`,
`big5` or `utf8` (and automatically honors `sjis_ext.bin` Shift-JIS tunnel tables and
`uif_config.json` character substitution when present in the game root). Legacy Windows
movie codecs (AVI/MPG/WMV) are skipped cleanly without stalling gameplay.

## Input and saves

Keyboard, mouse and wheel controls follow the original engine (left click / Space / Enter
advances, right click / Esc opens the system menu or closes overlays, Ctrl skips,
F5/F9 quick-save and quick-load, B/wheel-up opens backlog). Standard gamepad directions
and the left stick move the shared pointer; A clicks the left button and B the right.
Pause and exit release held controls.

Save semantics are `GAME_SAVE`: save progress in the game's save menu or quick-save,
synchronize the native files, then load from the game's load menu or quick-load after
restoring into a new launch. Native PC story save files (`data*.sav`, `tdata*.sav`,
`quick.sav` exceeding 32 bytes) enable capture; global progress or settings files alone
do not. The worker restores global progress, settings and slots before entering the title
screen and acknowledges only the exact revision persisted by the host.

Source, builds and dependency notices belong to the maintained
[`retrom-project/SystemNNN-Emberfall`](https://github.com/retrom-project/SystemNNN-Emberfall) fork.
Development candidates remain separate from immutable release pins. A catalog entry
does not promise compatibility with every SystemNNN game or patch.
