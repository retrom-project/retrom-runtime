# 文曲星 LavaX (`lavaxemu`)

- **Platform**: `lavax` (`文曲星 LavaX`)
- **Provider / Target**: `emulatorjs` / `lavaxemu`
- **Core fork**: `https://github.com/retrom-project/LavaXEmu` (upstream `AloysHF/LavaXEmu`, GPL-2.0-or-later)

## Content layout

- Single `.lav` or `.pac` program file, or a normalized store-mode `.zip` / directory containing one primary `.lav` at root alongside companion data trees (`LavaData/*`, `GVMdata/*`, `LTScore/*`, or root data files such as `BM_Stage.txt`).
- When companion files exist beside the `.lav` entry, `prepareRuntime` attaches them via the `game-files` (`EXTERNAL_FILE_SET`) lane so EmulatorJS mounts them into the Emscripten root before `retro_load_game`.

## Controls & saves

- Standard RetroPad maps D-Pad to LavaX arrows (`20`/`21`/`22`/`23`), `A` (`BUTTON_1`) to Enter (`13`), `B` (`BUTTON_2`) to Escape (`27`), `X` to Space (`32`), `Y` to `y`, `Start` to Help (`25`), `Select` to `F1` (`28`), `L`/`R` to Page Up/Page Down (`19`/`14`), and `L2`/`R2` to `F2`/`F3` (`29`/`30`).
- Full keyboard input is enabled by default (`keyboardInput: "enabled"`).
- Instant save states (`INSTANT`, `lavaxemu-state-v1-storage-v1`) capture complete VM memory, display state and virtual filesystem contents.
