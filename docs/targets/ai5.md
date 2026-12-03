# elf AI5WIN (AI5-SDL2)

The `ai5win` platform uses the `ai5` core (`AI5-SDL2`) and `retrom-runtime/ai5` Target.
Import an installed Windows elf AI5WIN game directory or STORE ZIP containing its configuration `.ini`
(such as `AI5WIN.INI`, `AI5CHS.INI`, or a title-specific `.ini`) together with its `.arc` archives
or loose `.mes` scripts, graphics, voices, BGM and any initial `FLAG*` save files. The runtime
recognizes projects strictly by structure without relying on game names.

For an installation disc or installer archive, install the game first and import the installed game
directory, optionally repacked as a STORE ZIP. Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent
caching. Mounting indexes the project tree without downloading `.arc` archives into memory.
The Emscripten pthread worker serves `/game` through a custom WASMFS backend with bounded Range reads
and an in-memory block cache; explicit preload fills the shared cache in bounded chunks and reuses
content identity across launches.

Chrome must provide cross-origin isolation (`SharedArrayBuffer`), module workers and `AudioWorklet`.
Core modules, Wasm (including upstream open-source fonts) and the fallback OFL CJK font (`NotoSansSC`)
are verified Provider assets. `textEncoding` selects `auto` (default, inspects `.ini` and `.mes`
scripts for Shift-JIS vs GBK), `sjis` or `gbk`. Secondary SDL windows (such as item windows, popup
menus, schedules and status windows) are folded into in-canvas overlays; all engine message boxes
and input dialogs use custom in-page `<dialog>` modals rather than browser `alert`/`confirm`/`prompt`.

## Input and saves

Keyboard and mouse controls follow the original engine. Standard gamepad directions and the left stick
drive the shared cursor in cursor mode (A left-click, B right-click) or engine directional/confirm
inputs when cursor mode is toggled off; X skips text, Y toggles secondary windows, Back opens quick
save/menu shortcuts, and Start confirms. Host pause suspends both the VM loop and AudioWorklet output.

Save semantics are `GAME_SAVE`: save progress inside the game (`FLAG*` slots), synchronize native
files via Retrom, and load from the game's menu in a new launch. Progress save files (`flag*`,
`*.sav`, `*.dat`, `*.flg` of at least 64 bytes) enable capture; read-only `/game` files are never
copied into saves unless modified by the game.

Source, builds and dependency notices belong to the maintained
[`retrom-project/ai5-sdl2`](https://github.com/retrom-project/ai5-sdl2) fork (GPL-2.0-or-later).
Development candidates remain separate from immutable release pins.
