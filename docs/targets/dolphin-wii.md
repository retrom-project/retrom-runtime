# Dolphin Wii (`wasm-dolphin`)

`retrom-runtime/dolphin-wii` consumes a single Nintendo Wii disc, WiiWare/Virtual Console WAD, or
executable image (`.wbfs`, `.iso`, `.gcz`, `.rvz`, `.ciso`, `.wia`, `.wad`, `.dol`, or `.elf`) as
`SEEKABLE_BLOB` through the fork-owned `dolphin-host-v1` module. No external BIOS dump is required:
the WebAssembly build embeds Dolphin's Wii NAND seed data (`Data/Sys/Wii`), replacement IPL fonts,
and free DSP ROMs.

The core runs in a same-origin blank frame with WebAssembly threads (`SharedArrayBuffer`),
cross-origin isolation, hardware WebGPU rendering (`WebGPU-Real` via detached `ImageBitmap`
presentation, with automatic CPU software renderer fallback), and Web Audio Worklet output
(with automatic scheduled-buffer fallback and host volume control).

Disc access uses the shared [Content I/O](../content-io.md) Range reader and bounded persistent
cache through a SharedArrayBuffer-backed Emscripten `CONTENTIOFS` mount in the dedicated Dolphin
worker. On-demand streaming keeps bounded Range windows without buffering the full disc image in
memory; explicit `PRELOAD` materializes the full image into persistent storage before boot so
gameplay runs offline and subsequent launches reuse the cached bytes.

The public `dolphin-state-v1-storage-v1` checkpoint binds an uncompressed native Dolphin save state
and Wii NAND title save data files to the disc SHA-256 (compressed once by the Provider storage
layer), within the 256 MiB payload limit. W3C Standard gamepads, independent keyboard controls, and
canvas IR pointing drive emulated Wii Remote input. Optional target options select `renderer`
(`auto`, `webgpu`, or `software`) and `wiiController` (`wiimote-nunchuk`, `wiimote`,
`wiimote-sideways`, `classic`, `wiimote-motionplus`, `wiimote-motionplus-nunchuk`, or `wiimote-nunchuk-motion`).
