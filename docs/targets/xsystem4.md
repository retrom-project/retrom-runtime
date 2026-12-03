# AliceSoft System 4

The `xsystem4` platform uses the `xsystem4` core (`xsystem4`) and `retrom-runtime/xsystem4` Target.
Import an installed Windows AliceSoft System 4 game directory or STORE ZIP containing `System40.ini`
(or `AliceStart.ini`) and `.ain` bytecode (AIN v0–v13) together with its `.ald`/`.afa`/`.alk` archives,
loose CG overlays (such as `NSPic/*.QNT`), movies and initial `SaveData/` files. The runtime
recognizes projects strictly by structure without relying on game names. Unsupported AIN v14+ titles
(such as Rance X, Dohna Dohna or Evenicle 2) are rejected with an explicit diagnostic at startup.

For an installation disc or installer archive, install the game first and import the installed game
directory, optionally repacked as a STORE ZIP. Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent
caching. Mounting indexes the project tree without downloading `.ald`/`.afa` archives into memory.
The Emscripten pthread worker serves `/game` through a custom WASMFS backend with bounded Range reads;
explicit preload fills the shared cache in bounded chunks and reuses content identity across launches.

Chrome must provide cross-origin isolation (`SharedArrayBuffer`), WebGL2, module workers and
`AudioWorklet`. Core modules, Wasm and the default OFL font (`NotoSansSC`) are verified Provider assets.
`textEncoding` selects `auto` (default, scores `.ain` text for Shift-JIS vs GBK), `sjis` or `gbk`.
All engine message boxes, confirmations and string inputs use custom in-page dialogs rather than
browser `alert`/`confirm`/`prompt`.

## Input and saves

Keyboard, mouse and wheel controls follow the original engine. Standard gamepad directions and the
left stick drive the shared pointer; A clicks the left button and B clicks the right. Host pause
suspends both the VM loop and AudioWorklet output cleanly.

Save semantics are `GAME_SAVE`: save progress (standard slots or quick saves) inside the game,
synchronize native files via Retrom, and load from the game's menu in a new launch. Progress save
files (`.rsm`, numbered `.asd`/`.sav` slots, quick saves) enable capture; system/config-only files
(`MsgSkip.asd`, `MsgSkipFlag.sav`, `*_Sys.ASD`, `key*.dat`) alone do not. Pre-existing bundled
`SaveData/` metadata is seeded without overriding user saves.

Source, builds and dependency notices belong to the maintained
[`retrom-project/xsystem4`](https://github.com/retrom-project/xsystem4) fork (GPL-2.0-or-later).
Pinned core release: `retrom-project/xsystem4` tag `retrom-core-g4caecfd7a524-r1` (`provider-sources.json`).
