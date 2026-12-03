# AVG32

## Content and text encoding

The `avg32` platform uses the unified `siglus` (`siglus_rs`) core and accepts an original game directory (`AVG32_PROJECT`) containing `GAMEEXE.INI` (or a renamed root `.ini` with `#`-directives, such as `air_cn.ini`) and `SEEN.TXT` (or loose `SEENnnn.TXT` scenario files).

The `nls` option selects the script text encoding (`auto`, `sjis`, `gbk`, `big5`, or `utf8`). The default `auto` detects the encoding from quoted strings in the game's `.ini` file.

## Content loading and browser requirements

The Target supports `ON_DEMAND_AND_PRELOAD`, using the shared [Content I/O](../content-io.md) Range readers and persistent cache. `PACL` archives (`SEEN.TXT`, `ALLPDT.PDL`, etc.), `KOEPAC` voice archives, and save slot tables read only their headers/tables on startup and fetch individual entries on demand.

WebAssembly JSPI (`Suspending` and `promising`) is required.

## Controls

Standard controls use the shared pointer cursor: directions and the left stick move it, A confirms through the left mouse button, and B opens the right-click system menu / goes back. System menus, scrollable 32-slot save/load lists, confirmation dialogs, and name entry are rendered in-canvas without native browser popups.

## Saves

Checkpoint semantics are `GAME_SAVE` (`avg32-save-files-v1`): save using the game's right-click save menu, synchronize the native save file (`SAVE.INI` or `#SAVENAME`, e.g. `SAVE.SAV`), import before a new instance starts, and load from the game's menu. Pre-allocated virgin save files with zero valid slots do not qualify as progress.

## Core distribution

AVG32 shares the unified `siglus` (`retrom-project/siglus_rs`) browser core assets (`assets/siglus/siglus.mjs` and `assets/siglus/siglus_bg.wasm`) and embedded OFL Noto Sans SC font.
