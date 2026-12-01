# Ren'Py (`renpy`)

- Provider: `retrom-runtime`
- Target ID: `renpy`
- Platform: `renpy`
- Core: `renpy_web`
- Content kind: `RENPY_PROJECT` (`ZIP_STORE`, game root at archive root containing `game/`)
- Content loading: `ON_DEMAND_AND_PRELOAD` (bounded Range reads over `.rpa` archives and loose `game/` files; full persistent cache supported in `PRELOAD` mode)
- Save semantics: `GAME_SAVE` (`renpy-native-save-v1`)

## Engine selection

`renpy_web` bundles official Ren'Py 8.6.2 (Python 3.12 / SDL3) and Ren'Py 7.8.7 (Python 2.7 / SDL2) WebAssembly runtimes. Under `engineVersion: "auto"` (default), the runtime inspects the game's project structure (`lib/py3-*`, `game/cache/bytecode-3*.rpyb`, `lib/py2-*`, `python2*.dll`, `renpy.code`, `renpy/vc_version.py`, etc.) and materializes only the required engine. Explicit overrides `"renpy8"` and `"renpy7"` are available via target options.

## Saves and screenshots

- Manual/quick saves in Ren'Py's save menu are coalesced and synchronized as `renpy-native-save-v1` bundles containing `/home/web_user/.renpy/**` plus any mutated/deleted writable root overlay files (such as `characters/*.chr`).
- Background `persistent` / `auto-*.save` writes are throttled to prevent frequent server uploads, while normal exit and explicit exports flush the latest complete state.
- Save screenshots prefer the embedded `screenshot.png` from the player's newly written `.save` archive with a `preserveDrawingBuffer` WebGL canvas fallback.

## Input

- Standard mouse and keyboard input work natively.
- Standard gamepads map 1:1 (D-pad / left stick to arrow keys, A to Enter, B to Escape) with raw browser gamepads masked from SDL to avoid duplicate events.
