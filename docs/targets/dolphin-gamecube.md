# Dolphin GameCube (`wasm-dolphin`)

`retrom-runtime/dolphin-gamecube` consumes a single Nintendo GameCube disc or executable image
(`.iso`, `.gcm`, `.gcz`, `.rvz`, `.ciso`, `.wia`, `.dol`, or `.elf`) as `SEEKABLE_BLOB` through
the fork-owned `dolphin-host-v1` module. No external BIOS dump is required: the WebAssembly build
embeds Dolphin's open-source GameCube replacement IPL fonts and free DSP ROMs.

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
and GameCube `MemoryCardFolder` / SRAM files to the disc SHA-256 (compressed once by the Provider
storage layer), within the 256 MiB payload limit. W3C Standard gamepads map 1:1 to a single
GameCube controller port with independent keyboard controls; pause, blur, visibility change, and
exit release all inputs. Optional target option `renderer` selects `auto` (default, WebGPU
preferred with software fallback), `webgpu`, or `software`.
