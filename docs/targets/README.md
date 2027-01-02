# Target guides

Use the generated [support catalog](../supported-platforms-and-cores.md) to find the exact `platformId`, `coreId`, `providerId` and `targetId`. These guides explain content preparation, browser requirements and restrictions for those integrations. An upstream core's extension list or a declared Target does not establish compatibility with every game.

## Shared rules

- Use the selected Target's capabilities and checkpoint declaration. `INSTANT` restores execution state, `GAME_SAVE` transfers native game data, and `NO_SAVE` offers no checkpoint. The public Provider boundary applies one gzip layer; adapter-native format names are not public storage formats.
- Range-based integrations use shared [Content I/O](../content-io.md). Native read sizes, cache blocks and HTTP fetch windows are different boundaries. Fetches may be coalesced or prefetched; ordinary on-demand loading and explicitly requested full preload have different transfer behavior.
- Supply firmware and dependencies from the runtime preparation result. Different cores for the same platform can require different firmware or DAT versions. Games and user-supplied firmware are not included in Provider releases.
- For current source tags, commits and asset checksums, use [provider-sources.json](../../provider-sources.json) and the [EmulatorJS source catalog](../../src/providers/emulatorjs/source-catalog.ts). Release aggregation and local candidate workflows are described in [Development and releases](../development.md).
- Follow [Provider integration](../provider-module-v1.md) for lifecycle and save APIs and [input mapping](../input-mapping.md) for shared controller conventions. Product acceptance records retain the exact game, build and tested scope separately.

## EmulatorJS

The [general EmulatorJS guide](emulatorjs-single-file.md) covers ordinary cartridge, computer and single-disc Targets. The following guides describe integrations with additional requirements:

| Guide | Targets or content |
| --- | --- |
| [Arcade sets](arcade.md) | FBNeo, FBAlpha, FBA2012 CPS1/CPS2, MAME2003/Plus and native MAME Current |
| [DOSBox Pure](dos.md) | `dosbox-pure` |
| [Dreamcast](dreamcast.md) / [Flycast arcade](flycast-arcade.md) | `flycast`, `flycast-naomi`, `flycast-naomi2`, `flycast-atomiswave` |
| [Daphne](daphne.md) | `daphne`, `NO_SAVE` |
| [NeoCD](neocd.md) | `neocd` |
| [SNES / bsnes](emulatorjs-bsnes.md) | `bsnes` |
| [Intellivision](intellivision.md) | `freeintv` |
| [PC-88](pc88-quasi88.md) | `quasi88` |
| [Uzebox](uzebox.md) | `uzem` |
| [文曲星 LavaX](lavaxemu.md) | `lavaxemu` |
| [Fantasy consoles and Lutro](tic80-fake08.md) | `lutro` and the native fantasy Targets below |
| [EmulatorJS PSP](emulatorjs-psp.md) | Declared `emulatorjs/ppsspp`, without a product binding |

## Independent Web/Wasm runtimes

| Guide | Targets in the `retrom-runtime` Provider |
| --- | --- |
| [SoftPAL / sena-rs](softpal.md) | `softpal` |
| [RPG Maker](rpgmaker.md) | `rpgmaker-2000`, `rpgmaker-2003`, `rpgmaker-xp`, `rpgmaker-vx`, `rpgmaker-vx-ace`, `rpgmaker-mv`, `rpgmaker-mz` |
| [MV desktop plugin boundary](rpgmaker-mv.md) | Additional behavior for `rpgmaker-mv` |
| [Visual novel engines](visual-novels.md) | `onscripter-yuri`, `kirikiri2-kag`, `tyranoscript` |
| [Artemis Engine](artemis.md) | `artemis` development candidate |
| [BGI / Ethornell](bgi.md) | `bgi` |
| [SiglusEngine](siglus.md) | `siglus` |
| [RealLive](reallive.md) | `reallive` |
| [AVG32](avg32.md) | `avg32` |
| [CatSystem2 Web](catsystem2.md) | `catsystem2` development candidate |
| [CMVS / CVNS](cmvs.md) | `cmvs` development candidate |
| [LiveMaker (livenyan)](livemaker.md) | `livemaker` development candidate |
| [QLIE (CrySirror)](qlie.md) | `qlie` development candidate |
| [N2System (CrySirror)](n2system.md) | `n2system` development candidate |
| [Majiro (Tyranor-Next-Majiro)](majiro.md) | `majiro` development candidate |
| [NeXAS (OpenNeXAS)](nexas.md) | `nexas` development candidate |
| [YU-RIS](yuris.md) | `yuris` development candidate |
| [AliceSoft System 1-3](system3.md) | `system3` |
| [AliceSoft System 3.x](xsystem35.md) | `xsystem35` |
| [AliceSoft System 4](xsystem4.md) | `xsystem4` |
| [FAVORITE FVP](fvp.md) | `fvp` |
| [Ren'Py](renpy.md) | `renpy` development candidate |
| [SystemNNN](systemnnn.md) | `systemnnn` development candidate |
| [elf AI5WIN](ai5.md) | `ai5` |
| [ShiinaRio (OpenShiina)](shiina.md) | `shiina` |
| [GameMaker / Butterscotch](gamemaker.md) | `butterscotch-gamemaker` |
| [LÖVE](love2d.md) | `love2d` |
| [WOLF RPG Editor (`wolf-web`)](wolf.md) | `wolf` development candidate |
| [JavaScript computer emulators](computer-runtimes.md) | `apple2-apple2js`, `bbc-jsbeeb`, `samcoupe` |
| [MAME machine families](mame-apple2.md) | `mame-apple2`, `mame-apple2e`, `mame-atom`, `mame-pv1000`, `mame-sg1000`, `mame-coleco` |
| [Arcade sets](arcade.md) | `mame-arcade` |
| [MSX](msx-webmsx.md) | `msx-webmsx` |
| [PC-98](np2kai-pc98.md) | `np2kai-pc98` |
| [Sharp X68000](px68k.md) | `px68k` |
| [PSP / PPSSPP](ppsspp.md) | `ppsspp` |
| [Dolphin GameCube (`wasm-dolphin`)](dolphin-gamecube.md) | `dolphin-gamecube` development candidate |
| [Dolphin Wii (`wasm-dolphin`)](dolphin-wii.md) | `dolphin-wii` development candidate |
| [PCSX2 PS2 (TabStationToo)](pcsx2-ps2.md) | `pcsx2-ps2` |
| [Play! PS2](play-ps2.md) | `play-ps2` |
| [ScummVM](scummvm.md) | `scummvm` |
| [Flash](flash-ruffle.md) | `flash-ruffle` |
| [Java ME](j2me.md) | `j2me` |
| [Mythroad (VMRP)](vmrp.md) | `vmrp` |
| [Symbian S60 (EKA2L1)](eka2l1.md) | `eka2l1` development candidate |
| [Pokémon Mini](gbe-pokemini.md) | `gbe-pokemini` |
| [Cave Story](nxengine.md) | `nxengine` |
| [OpenBOR](openbor.md) | `openbor` |
| [Fantasy consoles](tic80-fake08.md) | `tic80`, `fake08`, `wasm4` |
