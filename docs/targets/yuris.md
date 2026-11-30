# YU-RIS

The `yuris` platform uses the `yuris` core (`yuris-kernel`) and `retrom-runtime/yuris` Target.
Import a Windows YU-RIS game directory or ZIP containing its `.ypf` resource archives
(for example `data.ypf` or `pac/*.ypf`) or unpacked `ysbin/ysc.ybn` scripts. The runtime
recognizes the project without relying on game names. Keep accompanying executables,
patch `.ypf` packs, fonts and initial `save/` files intact: the core may inspect
executables for archive keys and read bundled `save/` files, but never executes Windows
programs or DLLs.

For an installation disc or an archive of its contents, run the original installer
first and import the complete installed directory, optionally repacked as a STORE ZIP.
Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range
readers and persistent caching. Mounting indexes the project file tree without
downloading full `.ypf` archives. Explicit preload fills the same cache in bounded
chunks, reports progress and holds its lease until exit. A new launch reuses content
identity across changing URLs. The worker transport only forwards bounded Range reads;
it owns no separate downloader or cache.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, `OffscreenCanvas`,
module workers and `AudioWorklet`. Core modules, Wasm and the default OFL font are
verified Provider assets. `textEncoding` selects `auto` (default), `original`, `gbk`,
`big5`, `cp949`, `cp1252`, `utf8` or `tunnel` for script/text decoding. Movie codecs
and external Windows DLL hooks retain upstream `yuris-kernel` limitations.

## Input and saves

Keyboard, mouse and wheel controls follow the original engine. Standard gamepad
directions and the left stick move the shared pointer; A clicks the left button and B
the right. Pause and exit release held controls.

Save semantics are `GAME_SAVE`: save progress in the game's menu, synchronize the
native files, then load from the game's menu after restoring into a new launch.
Native numbered progress slots (`save*.sd`, `qsave*.sd`, `asave*.sd`, `schs*.sd`
exceeding 64 bytes) enable capture; system/config `.sd` files alone do not. The worker
maintains a fresh user save overlay per launch, restores before interpreter boot, and
acknowledges only the exact revision persisted by the host. The runtime validates
bounded save snapshots and applies one public gzip layer.

Source, builds and dependency notices belong to the maintained
[`retrom-project/yuris-kernel`](https://github.com/retrom-project/yuris-kernel) fork.
Development candidates remain separate from immutable release pins. A catalog entry
does not promise compatibility with every YU-RIS game or patch.
