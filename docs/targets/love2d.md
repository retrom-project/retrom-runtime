# LÖVE (love.js)

The `love2d` platform uses the `love` core (`LÖVE (love.js)`) and the `retrom-runtime/love2d` Target.
Import a LÖVE 11.x or 12.x project directory or STORE ZIP whose root contains either `main.lua` (with optional
`conf.lua`, Lua scripts, shaders, fonts, audio and assets) or a single root `*.love` archive. The runtime
recognizes `LOVE_PROJECT` strictly by structure (non-empty tree, case-folded unique relative paths, and
root `main.lua` or a single root `*.love`) without relying on game names or titles.

Keep original archives unchanged; for loose game directories, import the game root directory or repack as
an uncompressed STORE ZIP so `main.lua` (or the single `*.love` file) sits at the archive root.

## Dual-engine selection (`engineVersion`)

The Target ships both LÖVE 11.5 (`assets/love/*`, SDL2) and LÖVE 12.0 (`assets/love12/*`, SDL3) behind the
shared `love-host-v1` bridge ABI and exposes the `engineVersion` Target option (`"auto" | "love11" | "love12"`,
defaulting to `"auto"`):

- `"auto"` reads a bounded head (≤8 KiB) of root `conf.lua` (case-insensitive; or root `conf.lua` inside a
  single root `*.love` archive via bounded ZIP EOCD inspection), strips Lua line/block comments, and selects
  `love12` when `t.version` declares major version `12` (e.g., `"12.0"`, `"12.1"`). Otherwise—including
  `11.x`, omitted `t.version`, or precompiled `\x1bLJ` bytecode `conf.lua`—it defaults cleanly to `love11`.
- `"love11"` or `"love12"` forces the selected engine directly without inspecting `conf.lua`.
- Only the resolved engine's three core assets (`assets/love/{love-bridge.mjs,love.js,love.wasm}` OR
  `assets/love12/{love-bridge.mjs,love.js,love.wasm}`) are downloaded and materialized on startup in both
  `ON_DEMAND` and `PRELOAD` modes.

## Content and browser

The Target supports `ON_DEMAND_AND_PRELOAD` through shared Content I/O v1 Range readers (`SYNC_WORKER`,
256 KiB fetch windows) and persistent caching. Mounting indexes `/game` without downloading audio,
textures, or `.love` archives into memory upfront; the Emscripten pthread worker serves `/game` through
a read-only WasmFS backend with bounded Range reads and a worker-side block cache. Explicit preload fills
the shared cache in bounded chunks and reuses content identity across launches.

Chrome must provide cross-origin isolation (`SharedArrayBuffer`), WebAssembly pthreads (`requiresThreads`),
WebGL2, and WebAudio. Core assets are verified Provider assets loaded through Content I/O. Both engines
statically provide PUC Lua 5.1.5 with `bit` (LuaBitOp), `ffi` (`cffi-lua` + `libffi`),
`table.new`/`table.clear`, a no-op `jit` compatibility table, and transparent LuaJIT bytecode decoding
across main and `love.thread` states.

## Input and saves

Keyboard and mouse inputs pass directly to SDL/LÖVE independently with device-pixel-accurate coordinates.
Standard W3C gamepads map strictly 1-to-1 to SDL GameController / Gamepad and `love.joystick` without
pointer/cursor emulation or keyboard fallback; touch devices use the shared `action` touch gamepad profile.
Host pause suspends the engine loop and audio output and releases active inputs.

Save semantics are `GAME_SAVE` (`love-game-save-v1`, 64 MiB limit; single gzip layer applied at the
Provider boundary). LÖVE's save directory (`XDG_DATA_HOME=/save`) streams case-preserved UTF-8 relative
save files from both main and `love.thread` workers to the host save store. Save progress inside the game,
synchronize via Retrom, and restore cleanly in a new launch.

Source, builds and dependency notices belong to the maintained
[`retrom-project/love`](https://github.com/retrom-project/love) fork:

- LÖVE 11.5 (`love`): upstream `love2d/love` `11.5` (zlib license; pinned release `retrom-core-11.5-r2`
  with deterministic corresponding source archive for LGPL-2.1 dependencies).
- LÖVE 12.0 (`love12`): upstream `love2d/love` `12.0` at `cc711ddd7f7ea4fe6b0f8c3aa280cd1cf96afa14` (zlib
  license, SDL3; pinned release `retrom-core-12.0-r1` with deterministic corresponding source archive).

Development candidates remain separate from immutable release pins.
