# Symbian S60 (EKA2L1)

- `platformId`: `symbian`
- `coreId`: `eka2l1`
- `providerId`: `retrom-runtime`
- `targetId`: `eka2l1`

## Content & Firmware

Provide a single Symbian installation package (`.sis`, `.sisx`) or N-Gage game card archive (`.ngage`).

User-supplied Symbian firmware and optional shared runtime packs are configured as conditional external dependencies (`EXTERNAL_FILE`):

- **S60v3 profile (`deviceProfile: "s60v3"`, 240×320 keypad):**
  - `symbian_s60v3.rom` (required): Symbian S60v3 device ROM image (e.g. Nokia 5320 RM-409 or N95 `SYM.ROM`).
  - `symbian_s60v3.rpkg` (optional): Matching S60v3 RPKG system archive.
- **S60v5 profile (`deviceProfile: "s60v5"`, 360×640 touch):**
  - `symbian_s60v5.rom` (required): Symbian S60v5 device ROM image (e.g. Nokia 5800 XpressMusic RM-356 `SYM.ROM`).
  - `symbian_s60v5.rpkg` (optional): Matching S60v5 RPKG system archive.
- **Optional shared runtime library packs:**
  - `symbian_openc.zip` (optional, active when `opencRuntime: true` or `qtRuntime: true`): Open C / C++ runtime SIS pack (`pips`, `openc_glib`, `openc_ssl`, `stdcpp`).
  - `symbian_qt.zip` (optional, active when `qtRuntime: true`): Qt for Symbian runtime SIS pack (`qt.sis`, `qtmobility.sis`, `qtwebkit.sis`).

During import, `configure` inspects the leading 128 KiB of `.sis`/`.sisx` headers to detect Symbian platform UIDs (`0x1028315F` → `s60v5`, `0x101F7961`/`0x102032BE`/`0x102752AE` → `s60v3`) and declared PIPS/OpenC++/Qt dependencies. All options remain editable in Review/Game Config.

Requires cross-origin isolation (`SharedArrayBuffer` / WebAssembly pthreads) and WebGL2 `OffscreenCanvas` support.

## Options, Resolution & Input

- `deviceProfile`: `"s60v3"` (default keypad profile) or `"s60v5"` (touchscreen profile).
- `opencRuntime` / `qtRuntime`: boolean toggles to pre-install optional Open C/C++ or Qt runtime packs onto `C:` before installing and launching the game UID.
- `rotation`: `"0"` (default), `"90"`, `"180"`, or `"270"` degrees for landscape Symbian games.
- Dynamic screen mode & aspect ratio synced from the Symbian window server (`240x320`, `320x240`, `360x640`, `640x360`).
- Video Modes (`videoModes`): All 5 standard Retrom WebGL2 presentation modes — `sharp-bilinear`, `pixel`, `adaptive-sharpen`, `smooth` (`5xBR-lv2` upscale shader), and `original`.
- Render Resolution (`renderResolutions`): Standard presets (`auto`, `720p`, `1080p`, `1440p`, `native` up to 4K) controlling high-resolution WebGL2 output surface sizing and EKA2L1 internal resolution scaling (`display_scale_factor`) for 3D OpenGL ES / OpenVG and Symbian vector UI/FreeType fonts, while preserving 1× pixel-exact Direct Screen Access (DSA) buffers for shader upscaling and logical-coordinate touch mapping.
- Keyboard: Arrow keys / WASD (D-pad), Enter / Space (OK), `Q` / `[` (Left Softkey), `E` / `]` (Right Softkey), `Backspace` (Clear), `0`–`9` (digits), `-` (`*`), `=` (`#`), `Tab` (Send).
- Standard Gamepad: D-pad / Left stick (directions), A (OK), B (Right Softkey), X (Left Softkey), Y (`5`), LB (`1`), RB (`3`), LT (`7`), RT (`9`), Select (`*`), Start (`#`).
- Pointer / Touch: Direct clicks/taps on the canvas forward Symbian pointer events (`eka2l1_web_touch`). Coarse-pointer devices show the shared on-screen phone stick and keypad for `s60v3` keypad profiles and use direct canvas touch for `s60v5`.

## Saves

`GAME_SAVE` semantics (`eka2l1-game-save-v1`, wrapped by the shared Provider gzip layer). Files created or modified under the active device's Symbian `C:` and `E:` drives relative to the post-install baseline (taken after any optional runtime packs and the game package are installed) are captured (up to 32 MiB uncompressed, 512 files) and restored before app launch on a new Launch.
