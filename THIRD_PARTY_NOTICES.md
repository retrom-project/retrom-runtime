# Third-party components

The independently implemented XP3 import normalizer cross-checks the classic Cx
expression grammar against GARbro's `KiriKiriCx.cs` (MIT), copyright (C) 2014-2016
by morkt, and xp3-brute 0.3.7 (MIT). Their original repositories are
<https://github.com/morkt/GARbro> and
<https://docs.rs/crate/xp3-brute/0.3.7/source/>. No native plugin, original game
control table or xp3-brute executable is bundled. GARbro's notice is retained:

> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to
> deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
> sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in
> all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
> FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
> IN THE SOFTWARE.

Release archives aggregate the following independently licensed components:

- Uzem — MIT — <https://github.com/retrom-project/libretro-uzem>;
  upstream <https://github.com/libretro/libretro-uzem> at `d991ee94547c8294abc1c4cb73d63116aa58b5bc`.
  The web build links the separately licensed EmulatorJS RetroArch fork; its GPL notice
  is included in the core release LICENSE alongside the Uzem notice. Source archives
  and exact build inputs accompany `retrom-core-gd991ee94547c-r1`.

- Ruffle — MIT OR Apache-2.0 — <https://github.com/retrom-project/ruffle>;
  `licenses/ruffle/LICENSE.md` includes dependency notices; `LICENSE_MIT` and `LICENSE_APACHE`
  retain the selfhosted package license texts. The underlying upstream is <https://github.com/ruffle-rs/ruffle>.

- EasyRPG Player — GPL-3.0-or-later — <https://github.com/retrom-project/Player>
- liblcf — MIT — <https://github.com/EasyRPG/liblcf>
- mkxp-z — GPL-2.0-or-later — <https://github.com/retrom-project/mkxp-z-libretro-emscripten>
- RetroArch — GPL-3.0-or-later — <https://github.com/libretro/RetroArch>
- Nostalgist — MIT — <https://github.com/arianrhodsandlot/nostalgist>
- fflate — MIT — <https://github.com/101arrowz/fflate>
- ONScripterYuri — GPL-2.0-or-later — <https://github.com/retrom-project/OnscripterYuri>
- Kirikiroid2 Web — GPL-3.0-only — <https://github.com/retrom-project/kirikiroid2-web>
- Butterscotch — AGPL-3.0-only — <https://github.com/retrom-project/Butterscotch>
- Retrom TyranoScript host bridge — MIT — <https://github.com/retrom-project/tyranoscript>
- J2ME Web — includes miniJVM (MIT/GPL-2.0), FreeJ2ME Plus (GPL-3.0-or-later), FFmpeg (LGPL-2.1-or-later),
  and the components detailed in the bundled `licenses/j2me/THIRD_PARTY_NOTICES.md`. The FreeJ2ME miniJVM
  adapter has no explicit upstream license; the upstream notice retains that redistribution limitation.
- TIC-80 — MIT — <https://github.com/retrom-project/TIC-80>; bundled `licenses/tic80/LICENSES.txt` contains upstream and dependency license texts.
- FAKE-08 — MIT — <https://github.com/retrom-project/fake-08>; bundled `licenses/fake08/LICENSES.txt` includes z8lua/Eris and other dependency notices.
- WASM-4 — ISC — <https://github.com/retrom-project/wasm4>
- ScummVM — GPL-3.0-or-later — <https://github.com/retrom-project/scummvm>; bundled
  `licenses/scummvm/COPYING`, `COPYRIGHT`, `AUTHORS` and component license texts accompany the
  engine plugins, support data and native detector. `licenses/scummvm/build-inputs.json` pins the
  upstream commit, SDK and supporting libraries used by the maintained fork build.

The TyranoScript engine itself is supplied by each game project and is not included in this aggregate release.
Only the independently authored Retrom host bridge and its MIT license are aggregated from the maintained fork.

The exact repository, release tag, commit and upstream asset used by a release are recorded in
`provider-sources.json` and the generated Provider Bundle provenance. Target behavior, checkpoint formats and
runtime files are recorded by the generated Provider declaration. GitHub source archives for those immutable
commits and the build workflows in the maintained forks are the corresponding source and build entry points.
Applications redistributing a release remain responsible for complying with the applicable licenses.

## Play!

Source: https://github.com/retrom-project/Play- (upstream https://github.com/jpd002/Play-),
base commit `83700b2c31e593bc94e845b4b31b797be84dda59`. Play! uses the BSD 2-Clause license.
The fork supplies its license and linked dependency notices with release artifacts;
the Provider preserves them at `licenses/play/LICENSE`. No game or BIOS is bundled.

## PCSX2 (TabStationToo)

Source: <https://github.com/retrom-project/TabStationToo> (upstream
<https://github.com/TabStationToo/TabStationToo>, built on
<https://github.com/PCSX2/pcsx2>), base commit
`d76ba9ff3e94093e6982408f08329b40cb553141`. TabStationToo and PCSX2 are
licensed under GPL-3.0-or-later. The fork collects `COPYING.GPLv3`, PCSX2's
`ThirdPartyLicenses.html`, and the pinned Emscripten runtime license into
`licenses/pcsx2/LICENSE`. Retrom's adapter license does not relicense the
engine or its dependencies. No PlayStation 2 game image or BIOS is bundled.
Development candidates record the exact source tree, `pcsx2-host-v1` ABI, and
generated asset hashes; stable release inputs must pin an immutable fork tag.

## NP2kai

Source: https://github.com/retrom-project/NP2kai, upstream AZO234/NP2kai commit
`5939e0c6d5985c4c08fc70f289a83290e5d3e6f7`. NP2kai includes MIT/BSD code and components
with additional licenses, including the GPL DOSBox FPU implementation. The fork's generated
`licenses/np2kai/LICENSE` preserves its upstream LICENSES collection, SDL2, libpng, zlib
and the pinned np2-wasm 0.3.1 Shinonome font notice. The exact corresponding source and linked-library source inputs are published alongside
`retrom-core-g5939e0c6d598-r2`; the build entry point remains in the fork; no game or proprietary BIOS image is distributed here.
## PX68K

Source: https://github.com/retrom-project/px68k-libretro, based on
uraraworks/px68k-libretro `561dcba6b11d04c9a6d7ca62998d5fb3f544aa49`, with
storage files from libretro/px68k-libretro
`0ad84d7058a12b7db4f7f7a906e87fad4e2f26f6`.

This core has mixed inherited licensing: root GPL-2.0 text, the WinX68k
noncommercial terms in `doc/kero_src.txt`, and FMGen's notice. Its full notices
are preserved in `licenses/px68k/LICENSES.txt` in the Provider bundle. The runtime
adapter's MIT license does not relicense the engine. No BIOS or game is included.

## OpenBOR

The maintained OpenBOR Web core comes from <https://github.com/retrom-project/openbor>.
`licenses/openbor/LICENSE` retains OpenBOR's BSD-style terms, copyright and endorsement
restriction. `licenses/openbor/LICENSES.txt` includes the complete GPL-2.0 text and
Advance interpolation header with its MAME-linking exception, plus SDL2, SDL_image,
XPaint GIF decoder, libpng, zlib, Ogg/Vorbis and Emscripten runtime notices.
The aggregate adapter license does not replace these component licenses. No game
PAKs are included. The fixed source commit and asset hashes are in `provider-sources.json`.

## PC-88 QUASI88

QUASI88/libretro uses the maintained fork <https://github.com/retrom-project/quasi88-libretro>,
based on libretro/quasi88-libretro commit `459bbc6e90caa3dc392ae8e64a9b0881b1e5ef77`.
The root BSD 3-Clause notice does not replace the original sound component terms.
The release LICENSE bundles the upstream root LICENSE, `src/snddrv/license.txt`
(historical MAME sound notices) and `src/fmgen/readme.txt` (FMGEN terms).
The same LICENSE includes the RetroArch GPL notice. The source archive contains the
core and build recipe; `retrom-fork.json` pins the corresponding linker source at
<https://github.com/EmulatorJS/RetroArch/tree/6dd4353937ef48b6ec0bfbdbb15d1c5992d86927>.
No NEC firmware or game content is included.

## GBE+ Pokémon Mini

- Upstream: https://github.com/shonumi/gbe-plus
- Maintained fork: https://github.com/retrom-project/gbe-plus
- Upstream commit: `05a05e931b3993ff3e6316b0d841a1fb4d3ac7a7`.
- License: GNU GPL version 2; bundles include `licenses/gbe_plus/LICENSE`.
- Browser source and the pinned Emscripten build belong to the core fork.
  The Provider consumes the fixed `retrom-core-g05a05e931b39-r1` release
  with the `gbe-pokemini-host-v1` ABI.
- Game ROMs and the required Pokémon Mini BIOS are user-supplied and are not bundled.

## PPSSPP

The independent PSP core is maintained in <https://github.com/retrom-project/ppsspp>, based on
<https://github.com/hrydgard/ppsspp> commit `2e6fd06ed6c77db467dea5fb3f67abd93457da20`. The complete engine and component
notices are bundled in `licenses/ppsspp/LICENSE`. They include PPSSPP, libkirk, FFmpeg, Lua,
libretro-common, libpng, zlib and other compiled dependencies. Retrom's adapter license does not
relicense these components. No PSP game or firmware image is bundled. Development candidates
record the exact source tree and generated asset hashes; release inputs must pin immutable fork tags.

## MAME dynamic-linking candidate

The maintained fork <https://github.com/retrom-project/mame> uses the libretro/MAME
source baseline `f65d5ba9bc42febea7cd76d4559827d0e1271581`. MAME as a whole is GPL-2.0;
individual files retain their own notices. `licenses/mame/LICENSES.txt` includes
MAME's COPYING, full `docs/legal` texts, bundled third-party license files and the
pinned Emscripten 3.1.74 license. The MIT adapter does not relicense the engine.
No Apple firmware or game content is distributed. The candidate descriptor records
the exact source tree, ABI and generated asset hashes; stable release inputs must
replace the development input with an immutable fork release.

## Siglus, RealLive and AVG32 browser core

Siglus, RealLive and AVG32 share one browser core derived from xmoezzz/siglus_rs at
88f9cee3c65061c90e42f3d39bbc4e804644903f. Engine modifications retain MPL-2.0;
FFmpeg-derived WMV/WMA portions retain LGPL-2.1-or-later and the Theora port
retains Xiph's BSD notices. Noto Sans SC uses OFL-1.1, embedded Epaint fonts
retain their OFL/UFL/MIT terms, patched wgpu-hal uses MIT OR Apache-2.0 and
patched CPAL uses Apache-2.0. `licenses/siglus/THIRD-PARTY-NOTICES.md` contains
the locked normal/build dependency inventory and full license texts.
Exact corresponding source, locked dependency sources, licensed font and
rebuild/relink instructions accompany the fixed core release:
<https://github.com/retrom-project/siglus_rs/releases/tag/retrom-core-g88f9cee3c650-r2>.
No game data, recovered keys, patch DLLs or upstream proprietary default font
is included in the Provider.

## AliceSoft browser cores (xsystem4, xsystem35-sdl2, system3-sdl2)

The AliceSoft System 4, System 3.x and System 1-3 browser cores are maintained in:

- <https://github.com/retrom-project/xsystem4> (fork of `nunuhara/xsystem4` at
  `4caecfd7a524e3edc6412b962b4c28ebdaabf929`, `libsys4` at
  `e2bf438d0156a2ca70fc6018fddf7c870794a2ca`, GPL-2.0-or-later; release
  <https://github.com/retrom-project/xsystem4/releases/tag/retrom-core-g4caecfd7a524-r1>)
- <https://github.com/retrom-project/xsystem35-sdl2> (fork of `kichikuou/xsystem35-sdl2`
  at `4cabebfdfe97a0aaeffc16acb2c3db112465f5a6`, GPL-2.0-or-later; includes TinySoundFont
  MIT and GPL-2.0 `TimGM6mb.sf2`; release
  <https://github.com/retrom-project/xsystem35-sdl2/releases/tag/retrom-core-g4cabebfdfe97-r1>)
- <https://github.com/retrom-project/system3-sdl2> (fork of `kichikuou/system3-sdl2` at
  `f29b13658a2bcd4ba5b85f890a575bd36b1a5b72`, `ymfm` at
  `10c72f79bea3e0ab66af32d4295519aa17e6ea0f`, GPL-2.0-or-later; release
  <https://github.com/retrom-project/system3-sdl2/releases/tag/retrom-core-gf29b13658a2b-r1>)

Each core bundles OFL-1.1 Noto Sans SC (`FONT-OFL.txt`), its full license text
(`COPYING`), `THIRD-PARTY-NOTICES.md` and deterministic GPL-2.0 corresponding source
archive (`licenses/{xsystem4,xsystem35,system3}/*-source.tar.gz`). Retrom's adapter
license does not relicense these engines; no game assets or proprietary fonts are included.

## FAVORITE FVP browser core (rfvp)

The FAVORITE View Point (FVP) browser core is maintained in
<https://github.com/retrom-project/rfvp> (fork of `xmoezzz/rfvp` at
`1f0c2795f26e3a7d705980f7de2a8891a513281c`, MPL-2.0; release
<https://github.com/retrom-project/rfvp/releases/tag/retrom-core-g1f0c2795f26e-r1>).
It bundles OFL-1.1 Noto Sans SC (`FONT-OFL.txt`), `LICENSE-MPL-2.0`,
`THIRD-PARTY-NOTICES.md` and its deterministic corresponding source archive
(`licenses/rfvp/rfvp-source.tar.gz`). Retrom's adapter license does not relicense
the engine; no game assets or upstream proprietary fonts are included.

## elf AI5WIN browser core (ai5-sdl2)

The elf AI5WIN browser core is maintained in
<https://github.com/retrom-project/ai5-sdl2> (fork of `nunuhara/ai5-sdl2` at
`ad7a703f1c9f56e127d23c10d54fec0dcd4eaef3`, `libai5` at
`9b490c3d311ff9f8c61a9ccca9a5fd419bfd926a`, `nulib` at
`e007d00c8ca8cca402c64e99e8deb1259fadb1a3`, GPL-2.0-or-later; release
<https://github.com/retrom-project/ai5-sdl2/releases/tag/retrom-core-gad7a703f1c9f-r1>).
It bundles OFL-1.1 Noto Sans SC (`FONT-OFL.txt`), its full GPL-2.0 license text
(`LICENSE`), `THIRD-PARTY-NOTICES.md` and its deterministic GPL-2.0 corresponding
source archive (`licenses/ai5/ai5-source.tar.gz`). Retrom's adapter license does
not relicense the engine; no game assets or proprietary fonts are included.

## LÖVE browser cores (love.js: LÖVE 11.5 and LÖVE 12.0)

The LÖVE browser cores are maintained in <https://github.com/retrom-project/love>:

- **LÖVE 11.5 (`love`)**: fork of `love2d/love` `11.5` at
  `6eb8d546736d5915a8b5af30b2cf33456dfdcb1a` (zlib license; Emscripten WebAssembly port with
  SDL2, FreeType, zlib, PhysicsFS, Ogg/Vorbis/Theora, libmodplug, Emscripten OpenAL,
  Lua 5.1.5, LuaBitOp, libffi, cffi-lua, MIT `luajit-decompiler-v2`, glslang, SPIRV-Cross,
  and LGPL-2.1 mpg123; release
  <https://github.com/retrom-project/love/releases/tag/retrom-core-11.5-r2>). Its release
  package includes `LICENSE`, `THIRD-PARTY-NOTICES.md`, and its deterministic corresponding
  source archive (`licenses/love/love-source.tar.gz`).
- **LÖVE 12.0 (`love12`)**: fork of `love2d/love` `12.0` at
  `cc711ddd7f7ea4fe6b0f8c3aa280cd1cf96afa14` (zlib license; Emscripten WebAssembly port with
  SDL3, FreeType, HarfBuzz, zlib, PhysicsFS, Ogg/Vorbis/Theora, libmodplug, bundled `dr` MP3,
  Emscripten OpenAL, Lua 5.1.5, LuaBitOp, libffi, cffi-lua, MIT `luajit-decompiler-v2`,
  glslang, and SPIRV-Cross; release
  <https://github.com/retrom-project/love/releases/tag/retrom-core-12.0-r1>). Its release
  package includes `LICENSE`, `THIRD-PARTY-NOTICES.md`, and its deterministic corresponding
  source archive (`licenses/love12/love12-source.tar.gz`).

Retrom's adapter license does not relicense either engine or its dependencies; no game assets
or proprietary fonts are included.

## ShiinaRio browser core (OpenShiina)

The ShiinaRio browser core is maintained in
<https://github.com/retrom-project/OpenShiina> (fork of `kagaminehaku/OpenShiina`
at `v0.9.1.1` / `ee7eab118eb3eb7822d1e5407c52d2b0ae95619d`, GPL-3.0-or-later,
including MIT ports and LGPL-2.1-or-later FFmpeg VC-1/WMA/ASF components under
GPL-3.0-or-later; release
<https://github.com/retrom-project/OpenShiina/releases/tag/retrom-core-0.9.1.1-r1>).
It bundles OFL-1.1 Noto Sans SC (`FONT-OFL.txt`), its full
GPL-3.0 license text (`LICENSE`), `THIRD-PARTY-NOTICES.md` and its deterministic
GPL-3.0 corresponding source archive (`licenses/openshiina/openshiina-source.tar.gz`).
Retrom's adapter license does not relicense the engine; no game assets, recovered
keys, or proprietary fonts are included.

## WOLF RPG Editor browser core (wolf-web)

The WOLF RPG Editor browser core is an original standalone Rust/WebAssembly
engine maintained in <https://github.com/retrom-project/wolf-web> (MPL-2.0).
Its distribution archive bundles OFL-1.1 Noto Sans SC (`FONT-OFL.txt`), the
independent GPL-2.0 TimGM6mb General MIDI SoundFont (`soundfont.sf2`,
`SOUNDFONT-GPL-2.0.txt`, lazily fetched only when a game plays MIDI),
`LICENSE`, `THIRD-PARTY-NOTICES.md` and its deterministic corresponding source
archive (`licenses/wolf_web/distribution/wolf-source.tar.gz`), accompanied by
`licenses/wolf_web/wolf-web-LICENSE.txt`. Retrom's adapter license does not
relicense the engine, bundled font, or SoundFont; no game assets or proprietary
fonts are included.
