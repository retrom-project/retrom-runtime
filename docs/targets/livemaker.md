# LiveMaker (livenyan)

The `livemaker` platform uses the `livenyan` core (`livenyan`) and `retrom-runtime/livemaker` Target.
Import a Windows LiveMaker game directory or STORE ZIP containing its VF archive executable
(`.exe` with embedded VF trailer), standalone `.dat` or split `.ext`/`.dat`/`.001` archive set,
or extracted `.lsb`/`.lpm` project files alongside `live.dll` and companion assets. The runtime
recognizes the project from standard LiveMaker layout without game-name whitelists and never
executes Windows programs or DLLs.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and
persistent caching. Mounting indexes the project file tree without downloading full `.exe`
or `.dat` archives. Explicit preload fills the same cache in bounded chunks, reports progress
and holds its lease until exit. A new launch reuses content identity across changing URLs.

Chrome must provide cross-origin isolation, `SharedArrayBuffer`, module workers and
`AudioWorklet`. Rendering outputs original game resolution (`videoModes: ["original", "smooth"]`),
and LiveMaker audio streams to `AudioWorklet`. General MIDI synthesis lazily loads the verified
shared `soundfont.sf2` (`TimGM6mb.sf2`) via Content I/O only on demand so games without `.mid`/`.midi`
tracks incur zero SoundFont download at startup.

Runtime options:
- `textEncoding`: `auto` (default), `sjis`, `gbk`, or `utf8`.

## Input and saves

Keyboard, mouse, wheel, and in-game menu controls follow the original engine.
Standard gamepad directions and the left stick move the shared pointer; A clicks the left
button and B clicks the right. Pause and exit release held controls.

Save semantics are `GAME_SAVE`: save progress in the game's standard or quick save slots,
synchronize native save data (`slots/*` and `global/*`), and load from the game's menu after
restoring into a new launch. Gameplay save slots (`slots/*`) enable capture; global/system-only
state (`global/*`) alone does not trigger progress saves or overwrite screenshots.

Source, builds and dependency notices belong to the maintained
[`retrom-project/livenyan`](https://github.com/retrom-project/livenyan) fork.
Development candidates remain separate from immutable release pins.
