# PCSX2 PS2 (TabStationToo)

`retrom-runtime/pcsx2-ps2` consumes a single PlayStation 2 disc image (`.iso`, `.bin`, `.img`,
`.chd`, `.cso`, `.zso`, or `.gz`) as `SEEKABLE_BLOB` together with a required 4 MiB PS2 BIOS ROM
(delivered as `EXTERNAL_FILE_SET`) through the fork-owned `pcsx2-host-v1` module. By default,
standard titles use `scph39001.bin` (`firmware/scph39001.bin`). Official Mainland China (`NTSC-C`)
discs declaring `SCCS-*` / `SLCS-*` in `SYSTEM.CNF` (inspected automatically on `.iso`, `.bin`,
`.img`, and CHD v5 `zstd`/`zlib`/uncompressed images, or explicitly via `biosRegion: "cn"`)
select the Mainland China BIOS set: required `scph50009.bin` (`firmware/scph50009.bin`) +
`scph50009.rom2` (`firmware/scph50009.rom2`, GB18030 font extension for `rom0:ADDROM2`) and
optional `scph50009.rom1` (`firmware/scph50009.rom1`).
During host import (`normalize-content`), single-file PS2 `.gz` disc images are automatically
stream-converted into seekable CHD v5 (`zstd`) `.chd` images so both `pcsx2-ps2` and `play-ps2`
can stream them over HTTP Range without scanning or indexing the entire gzip stream at boot.
The core runs in a same-origin blank frame with WebAssembly threads (`SharedArrayBuffer`),
cross-origin isolation, WebGPU hardware rendering (with automatic 2D software renderer fallback),
and Web Audio Worklet SPU2 sound output.

Disc access uses the shared [Content I/O](../content-io.md) Range reader and bounded persistent
cache through PCSX2's shared-memory `WebDisc` request block. On-demand streaming keeps bounded
Range windows and survives transient network outages; explicit `PRELOAD` materializes the full
disc and BIOS into persistent storage before boot.

The public `pcsx2-state-v1-storage-v1` checkpoint binds an uncompressed native `.p2s` save state
and active 8 MiB `.ps2` memory cards to the disc SHA-256 (compressed once by the Provider storage
layer), within the 256 MiB payload limit. Standard gamepads support two DualShock 2 ports with
independent keyboard controls; pause, blur, and exit release all inputs. Optional target options
expose `renderer` (`auto` / `webgpu` / `software`), `upscale` (`1` / `2`), `eeCycleRate`
(`-3`..`0`), and `biosRegion` (`auto` / `us` / `cn`).
