# LÖVE (love.js)

The `love2d` platform uses the `love` core (`LÖVE (love.js)`) and the `retrom-runtime/love2d` Target.
Import a LÖVE 11.x project directory or STORE ZIP whose root contains either `main.lua` (with optional
`conf.lua`, Lua scripts, shaders, fonts, audio and assets) or a single root `*.love` archive. The runtime
recognizes `LOVE_PROJECT` strictly by structure (non-empty tree, case-folded unique relative paths, and
root `main.lua` or a single root `*.love`) without relying on game names or titles.

Keep original archives unchanged; for loose game directories, import the game root directory or repack as
an uncompressed STORE ZIP so `main.lua` (or the single `*.love` file) sits at the archive root.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O v1 Range readers (`SYNC_WORKER`,
256 KiB fetch windows) and persistent caching. Mounting indexes `/game` without downloading audio,
textures, or `.love` archives into memory upfront; the Emscripten pthread worker serves `/game` through
a read-only WasmFS backend with bounded Range reads and a worker-side block cache. Explicit preload fills
the shared cache in bounded chunks and reuses content identity across launches.

Chrome must provide cross-origin isolation (`SharedArrayBuffer`), WebAssembly pthreads (`requiresThreads`),
WebGL2, and WebAudio. Core assets (`assets/love/love-bridge.mjs`, `love.js`, `love.wasm`) are verified
Provider assets loaded through Content I/O. The core statically provides PUC Lua 5.1.5 with `bit`
(LuaBitOp), `ffi` (`cffi-lua` + `libffi`), `table.new`/`table.clear`, and a no-op `jit` compatibility table
across both main and `love.thread` states, together with generic desktop-GLSL to GLSL ES 3.00 fallback
lowering for WebGL2 shaders.

## Input and saves

Keyboard and mouse inputs pass directly to SDL2/LÖVE independently with device-pixel-accurate coordinates.
Standard W3C gamepads map strictly 1-to-1 to SDL2 GameController / `love.joystick` without pointer/cursor
emulation or keyboard fallback; touch devices use the shared `action` touch gamepad profile. Host pause
suspends the engine loop and audio output and releases active inputs.

Save semantics are `GAME_SAVE` (`love-game-save-v1`, 64 MiB limit; single gzip layer applied at the
Provider boundary). LÖVE's save directory (`XDG_DATA_HOME=/save`) streams case-preserved UTF-8 relative
save files from both main and `love.thread` workers to the host save store. Save progress inside the game,
synchronize via Retrom, and restore cleanly in a new launch.

Source, builds and dependency notices belong to the maintained
[`retrom-project/love`](https://github.com/retrom-project/love) fork (upstream `love2d/love` `11.5`,
zlib license; pinned release `retrom-core-11.5-r1` with deterministic corresponding source archive for
LGPL-2.1 dependencies). Development candidates remain separate from immutable release pins.
