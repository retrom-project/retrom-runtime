# Symbian S60 (EKA2L1)

- `platformId`: `symbian`
- `coreId`: `eka2l1`
- `providerId`: `retrom-runtime`
- `targetId`: `eka2l1`

## Content & Firmware

Provide a single Symbian installation package (`.sis`, `.sisx`) or N-Gage game card archive (`.ngage`).

User-supplied Symbian firmware is required as external dependencies (`EXTERNAL_FILE`):

- `symbian.rom` (required): Symbian device ROM image (e.g. Nokia 5320 RM-409 S60v3 FP2 ROM, or N-Gage `SYM.ROM`).
- `symbian.rpkg` (optional): Matching Symbian RPKG system archive for S60v3/S60v5 devices (omit for N-Gage ROM-only setups).

Requires cross-origin isolation (`SharedArrayBuffer` / WebAssembly pthreads) and WebGL2 `OffscreenCanvas` support.

## Options, Resolution & Input

- Target option `rotation`: `"0"` (default), `"90"`, `"180"`, or `"270"` degrees for landscape Symbian games.
- Dynamic screen mode & aspect ratio synced from the Symbian window server (`240x320`, `320x240`, `360x640`, etc.).
- Keyboard: Arrow keys / WASD (D-pad), Enter / Space (OK), `Q` / `[` (Left Softkey), `E` / `]` (Right Softkey), `Backspace` (Clear), `0`–`9` (digits), `-` (`*`), `=` (`#`), `Tab` (Send).
- Standard Gamepad: D-pad / Left stick (directions), A (OK), B (Right Softkey), X (Left Softkey), Y (`5`), LB (`1`), RB (`3`), LT (`7`), RT (`9`), Select (`*`), Start (`#`).
- Pointer / Touch: Direct clicks/taps on the canvas forward Symbian pointer events (`eka2l1_web_touch`). Coarse-pointer devices also show the shared on-screen phone stick and keypad.

## Saves

`GAME_SAVE` semantics (`eka2l1-game-save-v1`, wrapped by the shared Provider gzip layer). Files created or modified under Symbian `C:` and `E:` drives relative to the post-install baseline are captured (up to 32 MiB uncompressed, 512 files) and restored into `/data/drives/{c,e}/` before app launch on a new Launch.
