# AliceSoft System 1-3

The `system3` platform uses the `system3` core (`system3-sdl2`) and `retrom-runtime/system3` Target.
Import an AliceSoft System 1/2/3 game directory or STORE ZIP containing `ADISK.DAT` (or `DISKA.DAT`,
`GDISK.DAT`, `AGAME.DAT`, `ADISK.PAT`, `system3.ini`) together with its graphics, FM/MDA music and
optional `bgm/playlist.txt` + audio tracks.

For an installation disc or installer archive, install the game first and import the installed game
directory, optionally repacked as a STORE ZIP. Keep original media unchanged.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O Range readers and persistent
caching. Mounting indexes the project tree without preloading all game archives into memory. The
Emscripten pthread worker serves `/game` through a custom WASMFS backend with bounded Range reads;
explicit preload fills the shared cache in bounded chunks and reuses content identity across launches.

Chrome must provide cross-origin isolation (`SharedArrayBuffer`), module workers and `AudioWorklet`.
Core modules, Wasm and the default OFL font (`NotoSansSC`) are verified Provider assets; games that ship
an explicit `fontfile` in `system3.ini` also load cleanly through `/game`. FM (`ymfm`), PCM and playlist
BGM playback run through the native `AudioWorklet`. All text inputs and dialogs use custom in-page
`<dialog>` elements rather than browser `alert`/`confirm`/`prompt`.

## Input and saves

Keyboard, mouse and wheel controls follow the original engine. Standard gamepad directions and the
left stick drive the shared pointer; A clicks the left button and B clicks the right. Host pause
suspends both the VM loop and AudioWorklet output cleanly.

Save semantics are `GAME_SAVE`: save progress inside the game (`ASLEEP_*.DAT` / `.sav` / `.asd`),
synchronize native save files via Retrom, and load from the game's menu in a new launch. Progress save
files enable capture; `msgskip.dat` or config-only files alone do not.

Source, builds and dependency notices belong to the maintained
[`retrom-project/system3-sdl2`](https://github.com/retrom-project/system3-sdl2) fork (GPL-2.0-or-later).
Pinned core release: `retrom-project/system3-sdl2` tag `retrom-core-gf29b13658a2b-r1` (`provider-sources.json`).
