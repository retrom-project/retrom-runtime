# CMVS / CVNS

The `cmvs` platform uses the `cmvs` core (`cmvs-rs`) and `retrom-runtime/cmvs` Target.
Import a Windows CMVS or CVNS game directory or STORE ZIP containing its `data/pack/`
directory with `data/pack/start.ps3`, `data/pack/start.ps2`, or `data/pack/start.pss`
alongside `data/pack/script.cpz` and accompanying `.cpz` / `data/music/` / `data/imgvideo/`
assets. The runtime recognizes the project from standard engine layout without game-name
whitelists. Keep accompanying executables (`cmvs.exe`, `cmvs32.exe`, `cmvs64.exe`, `cvns.exe`),
`cmvs.cfg`/`cvns.cfg`, and `key.cfg` intact: the core inspects headers for build identification
and key bindings, but never executes Windows programs or DLLs.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range
readers and persistent caching. Mounting indexes the project file tree without
downloading full `.cpz` archives. Explicit preload fills the same cache in bounded
chunks, reports progress and holds its lease until exit. A new launch reuses content
identity across changing URLs.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, `OffscreenCanvas`,
module workers and `AudioWorklet`. Rendering uses WebGPU or WebGL2 (`wgpu/webgl`) with
Worker-side CPU fallback. MGV movies decode in pure Rust (`cmvs-video::TheoraFactory`),
and CMVS/CVNS audio streams through a pure-Rust software mixer to `AudioWorklet`.

Runtime options:
- `textEncoding`: `auto` (default), `shift-jis`, `gbk`, or `utf-8`.
- `engineProfile`: `auto` (default, using registry and PE/container headers) or an explicit
  CMVS/CVNS engine build profile (`cmvs-20070119` through `cmvs-20221105`, `cvns-20040515`
  through `cvns-20090203`) for unlisted or patched builds.

## Input and saves

Keyboard, mouse, wheel, and in-game menu/bottom toolbar controls follow the original engine.
Standard gamepad directions and the left stick move the shared pointer; A clicks the left
button and B clicks the right. Pause and exit release held controls. In-game save comment
prompts render via a custom overlay rather than browser native dialogs.

Save semantics are `GAME_SAVE`: save progress in the game's standard or quick save slots,
synchronize native `/user/` files (`saveNNN.dat`, `system.dat`, `cmvs.cfg`/`cvns.cfg`), and
load from the game's menu after restoring into a new launch. Numbered gameplay save slots
(`CSV2`..`CSV9` for CMVS, `CSP1`..`CSP9` for CVNS) enable capture; system-only files
(`system.dat` or CVNS `CSS0` `save000.dat`) alone do not.

Source, builds and dependency notices belong to the maintained
[`retrom-project/cmvs-rs`](https://github.com/retrom-project/cmvs-rs) fork.
Development candidates remain separate from immutable release pins.
