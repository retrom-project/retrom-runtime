# RealLive

## Content and text encoding

The `reallive` platform uses the unified `siglus` (`siglus_rs`) core and accepts an original game directory (`REALLIVE_PROJECT`) containing `Gameexe.ini` (or a renamed root `.ini` with `#`-directives) and `SEEN.TXT` (or loose `SEENnnnn.TXT` scenario files).

The `nls` option selects the script text encoding (`auto`, `sjis`, `gbk`, `big5`, `utf8`, `western`, or `korean`). The default `auto` reads RLdev metadata from scenarios when present and falls back to Shift-JIS.

## Content loading and browser requirements

The Target supports `ON_DEMAND_AND_PRELOAD`, using the shared [Content I/O](../content-io.md) Range readers and persistent cache. Scenario archives (`SEEN.TXT`) and voice archives (`KOEPAC` / `NWK` / `OVK`) read only their table of contents on open and fetch entries on demand. Movie playback decodes MPEG-1/2 streams incrementally without worker threads.

WebAssembly JSPI (`Suspending` and `promising`) is required.

## Controls

Standard controls use the shared pointer cursor: directions and the left stick move it, A confirms through the left mouse button, and B uses the right mouse button. In-game menus, save/load slot lists, text input boxes (`CreateInput`), and settings dialogs are rendered in-canvas without native browser popups.

## Saves

Checkpoint semantics are `GAME_SAVE` (`reallive-save-files-v1`): save using the game's native save or quick-save menu (`savedata_rs/saveNNN.sav`), synchronize the archive, import before a new instance starts, and load from the game's menu. Settings alone do not qualify as progress.

## Core distribution

RealLive shares the unified `siglus` (`retrom-project/siglus_rs`) browser core assets (`assets/siglus/siglus.mjs` and `assets/siglus/siglus_bg.wasm`) and embedded OFL Noto Sans SC font.
