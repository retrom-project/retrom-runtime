# Mythroad (VMRP)

- `platformId`: `mrp`
- `coreId`: `vmrp`
- `providerId`: `retrom-runtime`
- `targetId`: `vmrp`

## Content

Provide a single `.mrp` file (`MRPG` header). The core mounts the file under `/mythroad/game.mrp` together with the bundled Mythroad runtime (`cfunction.ext`), UCS2 bitmap fonts (`gb12.uc2`, `gb12v2.uc2`, `gb16.uc2`), and standard Mythroad plugins (`plugins/netpay.mrp`, `plugins/flaengine.mrp`, `plugins/ose/brwcore.mrp`), and starts it directly via `start.mr` without a launcher menu.

## Resolution & Input

- Fixed logical viewport: `240x320` (RGB565).
- Keyboard: Arrow keys / WASD (directions), Enter / Space (confirm), `Q` / `[` (left soft key), `E` / `]` (right soft key), `0`–`9` (digits), `-` (`*`), `=` (`#`), `Tab` (Send).
- Standard Gamepad: D-pad / Left stick (directions), A (confirm), B (right soft key), X (left soft key), Y (`1`), LB (`3`), RB (`7`), LT (`9`), RT (`0`), Select (`*`), Start (`#`).
- Pointer / Touch: Direct clicks/taps on the canvas dispatch Mythroad touch events (`MR_MOUSE_DOWN/MOVE/UP`). On coarse-pointer devices, an on-screen directional stick and mobile keypad are displayed alongside the viewport.

## Saves

`GAME_SAVE` semantics (`vmrp-game-save-v1`, wrapped by the shared Provider gzip layer). All files written under `/mythroad/` relative to the initial system baseline are captured (up to 8 MiB uncompressed) and restored into `/mythroad/` before startup on a new Launch.
