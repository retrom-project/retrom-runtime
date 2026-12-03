# AliceSoft System 3.x

The `xsystem35` platform uses the `xsystem35` core (`xsystem35-sdl2`) and `retrom-runtime/xsystem35` Target.
Import an installed Windows AliceSoft System 3.5/3.6/3.8/3.9 game directory or STORE ZIP containing
scenario/data `.ALD` archives (`*SA.ALD`, `*GA.ALD`, `*MA.ALD`, `*WA.ALD`, `ADISK.ALD`), `xsystem35.gr`,
or `System39.ain`/`System39.ini`.

For an installation disc or installer archive, install the game first and import the installed game
directory, optionally repacked as a STORE ZIP. Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent
caching. Mounting indexes the project tree without downloading `.ALD` archives into memory. The
Emscripten pthread worker serves `/game` through a custom WASMFS backend with bounded Range reads;
explicit preload fills the shared cache in bounded chunks and reuses content identity across launches.

Chrome must provide cross-origin isolation (`SharedArrayBuffer`), WebGL2/2D OffscreenCanvas, module
workers and `AudioWorklet`. Core modules, Wasm, the OFL font (`NotoSansSC`) and the GPL-2.0 SoundFont
(`TimGM6mb.sf2`) for in-process `TinySoundFont` MIDI playback are verified Provider assets. All dialogs,
confirmations and menus use in-canvas MicroUI or custom `<dialog>` elements rather than browser
`alert`/`confirm`/`prompt`.

## Input and saves

Keyboard, mouse and wheel controls follow the original engine. Standard gamepad directions and the
left stick drive the shared pointer; A clicks the left button and B clicks the right. Host pause
suspends the game loop, PCM/BGM audio and AudioWorklet MIDI output cleanly.

Save semantics are `GAME_SAVE`: save progress inside the game, synchronize native `.asd`/`.sav`/`.dat`
files via Retrom, and load from the game's menu in a new launch. Progress save files enable capture;
message-skip/config-only files alone do not.

Source, builds and dependency notices belong to the maintained
[`retrom-project/xsystem35-sdl2`](https://github.com/retrom-project/xsystem35-sdl2) fork (GPL-2.0-or-later).
Pinned core release: `retrom-project/xsystem35-sdl2` tag `retrom-core-g4cabebfdfe97-r1` (`provider-sources.json`).
