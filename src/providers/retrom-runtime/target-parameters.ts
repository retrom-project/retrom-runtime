import type {PSPParameters} from "../../psp/core.js";
import {kirikiriOverlayArchives} from "../../kirikiri/overlays.js";
import type {GBEParameters} from "../../gbe-pokemini/core.js";
import type {NXEngineParameters} from "../../nxengine/core.js";
import type {NP2Parameters} from "../../np2kai/adapter.js";
import type {OpenBORParameters} from "../../openbor/adapter.js";
import type {Px68kParameters} from "../../px68k/core.js";
import type {WebMSXParameters} from "../../webmsx/adapter.js";
import scummvmLayout from "../../scummvm/core-layout.json" with {type: "json"};
import {officialRtp} from "../../runtime/rpg-rtp.js";
import type {ScummvmParameters} from "../../scummvm/parameters.js";
import {parseDolphinOptions, type DolphinParameters} from "../../dolphin/core.js";
import type {Pcsx2Parameters, Pcsx2TargetOptions} from "../../pcsx2/core.js";
import type {PlayParameters} from "../../play/core.js";
import {catSystem2SaveIdentity, catSystem2TextEncodings, type CatSystem2TextEncoding} from "../../catsystem2/options.js";

export function dolphin(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): DolphinParameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  const options = parseDolphinOptions(envelope.runtime.targetId, envelope.targetOptions);
  if (!options) {invalidRequest();}
  return {disc: seekableSource(game), options, runtimeBaseUrl: assetBase(envelope, "dolphin"), assetIndex};
}

export function pcsx2(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): Pcsx2Parameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  const bios = resource(envelope, "external", "EXTERNAL_FILE_SET");
  const raw = envelope.targetOptions;
  const options: Pcsx2TargetOptions = {};
  if (raw.renderer === "auto" || raw.renderer === "webgpu" || raw.renderer === "software") {
    options.renderer = raw.renderer;
  } else if (raw.renderer !== undefined) {invalidRequest();}
  if (raw.upscale === 1 || raw.upscale === 2) {
    options.upscale = raw.upscale;
  } else if (raw.upscale !== undefined) {invalidRequest();}
  if (raw.eeCycleRate === -3 || raw.eeCycleRate === -2 || raw.eeCycleRate === -1 || raw.eeCycleRate === 0) {
    options.eeCycleRate = raw.eeCycleRate;
  } else if (raw.eeCycleRate !== undefined) {invalidRequest();}
  if (raw.biosRegion !== undefined && raw.biosRegion !== "auto" && raw.biosRegion !== "us" && raw.biosRegion !== "cn") {
    invalidRequest();
  }
  return {disc: seekableSource(game), bios: bios.files, options, runtimeBaseUrl: assetBase(envelope, "pcsx2"), assetIndex};
}

export function play(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): PlayParameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  return {disc: seekableSource(game), runtimeBaseUrl: assetBase(envelope, "play"), assetIndex};
}

export function jsbeeb(envelope: LaunchEnvelopeV1) {
  const game = resource(envelope, "game", "ROM_BLOB");
  const bios = resource(envelope, "external", "EXTERNAL_FILE_SET");
  return {
    game: {url: game.url, sha256: game.sha256, sizeBytes: game.sizeBytes},
    bios: bios.files,
    runtimeBaseUrl: assetBase(envelope, "jsbeeb/site"),
  };
}
export function apple2js(envelope: LaunchEnvelopeV1) {
  const game = resource(envelope, "game", "ROM_BLOB");
  const bios = resource(envelope, "external", "EXTERNAL_FILE_SET");
  return {game: {url: game.url, sha256: game.sha256, sizeBytes: game.sizeBytes},
    bios: bios.files, runtimeBaseUrl: assetBase(envelope, "apple2js/site")};
}
export function samcoupe(envelope: LaunchEnvelopeV1) {
  const game = resource(envelope, "game", "ROM_BLOB");
  const bios = resource(envelope, "external", "EXTERNAL_FILE_SET");
  return {
    game: {url: game.url, sha256: game.sha256, sizeBytes: game.sizeBytes},
    bios: bios.files,
    runtimeBaseUrl: assetBase(envelope, "samcoupeweb"),
  };
}
import type {FantasyParameters} from "../../fantasy-console/core.js";
import {j2meScreenSizes, parseJ2meScreenSize, type J2meParameters, type J2meScreenSize} from "../../j2me/parameters.js";
import type {FileTreeSource, SeekableBlobSource} from "../../contract.js";
import type {AssetIndexV1, LaunchEnvelopeV1, RuntimeResourceV1} from "../../provider/module-api.js";
import type {EasyRpgParameters} from "../../easyrpg/parameters.js";
import type {MkxpParameters} from "../../mkxp/parameters.js";
import type {NativeRpgParameters} from "../../native-web/parameters.js";
import type {OnsParameters} from "../../ons/parameters.js";
import type {KirikiriParameters} from "../../kirikiri/parameters.js";
import {kirikiriEngineArguments} from "../../kirikiri/arguments.js";
import type {ButterscotchParameters} from "../../butterscotch/parameters.js";
import type {TyranoScriptParameters} from "../../tyranoscript/parameters.js";
import type {Wasm4Parameters} from "../../wasm4/parameters.js";
import type {RuffleParameters} from "../../ruffle/adapter.js";

const rgssRtp = {1: officialRtp.RPGXP, 2: officialRtp.RPGVX, 3: officialRtp.RPGVXACE} as const;

export function ruffle(envelope: LaunchEnvelopeV1): RuffleParameters {
  const game = resource(envelope, "game", "ROM_BLOB");
  return {contentDigest: game.sha256, swfSizeBytes: game.sizeBytes,
    swfUrl: game.url, runtimeBaseUrl: assetBase(envelope, "ruffle")};
}

export function easyRpg(envelope: LaunchEnvelopeV1, implementation: Readonly<Record<string, unknown>>): EasyRpgParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const rtp = optionalResource(envelope, "rtp", "FILE_TREE");
  if (implementation.engineMode !== "rpg2k" && implementation.engineMode !== "rpg2k3") {invalidRequest();}
  return {
    sessionId: envelope.session.id,
    engineMode: implementation.engineMode,
    projectRootUrl: `${game.indexUrl}/`,
    rtpSource: rtp ? fileTreeSource(rtp) : null,
    runtimeBaseUrl: assetBase(envelope, "easyrpg"),
    ...optionalTranslationParameter(envelope),
  };
}

export function mkxp(
  envelope: LaunchEnvelopeV1,
  implementation: Readonly<Record<string, unknown>>,
  assetIndex: AssetIndexV1,
): MkxpParameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  const jsPath = "assets/mkxp/mkxp-z_libretro.js";
  const wasmPath = "assets/mkxp/mkxp-z_libretro.wasm";
  const js = assetIndex[jsPath];
  const wasm = assetIndex[wasmPath];
  if (!js || !wasm || ![1, 2, 3].includes(Number(implementation.rgssVersion))) {invalidRequest();}
  const rgssVersion = implementation.rgssVersion as 1 | 2 | 3;
  return {
    core: {
        jsSha256: js.sha256,
        jsSizeBytes: js.sizeBytes,
        jsUrl: `${envelope.runtime.runtimeBaseUrl}${jsPath}`,
        wasmSha256: wasm.sha256,
        wasmSizeBytes: wasm.sizeBytes,
        wasmUrl: `${envelope.runtime.runtimeBaseUrl}${wasmPath}`,
      },
    projectArchive: seekableSource(game),
    rgssVersion,
    // The core mounts an RTP by the name Game.ini declares; each RGSS engine has exactly one official package.
    rtpArchives: resources(envelope, "rtp", "SEEKABLE_BLOB").map((entry) => ({
        ...seekableSource(entry), declaredName: rgssRtp[rgssVersion],
      })),
    runtimeBaseUrl: assetBase(envelope, "mkxp"),
    ...optionalTranslationParameter(envelope),
  };
}

export function nativeRpg(
  envelope: LaunchEnvelopeV1,
  implementation: Readonly<Record<string, unknown>>,
): NativeRpgParameters {
  const game = resource(envelope, "game", "NATIVE_WEB");
  if (implementation.bridgeProfile !== "RPGMV" && implementation.bridgeProfile !== "RPGMZ") {invalidRequest();}
  const overlayRoot = envelope.targetOptions.overlayRoot === undefined ? null : envelope.targetOptions.overlayRoot;
  if (overlayRoot !== null && typeof overlayRoot !== "string") {invalidRequest();}
  return {
    sessionId: envelope.session.id,
    bridgeProfile: implementation.bridgeProfile,
    uniqueOrigin: game.origin,
    ...(overlayRoot !== null ? {overlayRoot} : {}),
  };
}

export function ons(envelope: LaunchEnvelopeV1): OnsParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const encoding = envelope.targetOptions.scriptEncoding;
  if (encoding !== "gbk" && encoding !== "sjis" && encoding !== "utf8") {invalidRequest();}
  return {
    contentDigest: game.contentDigest,
    projectIndexUrl: game.indexUrl,
    runtimeBaseUrl: assetBase(envelope, "ons"),
    scriptEncoding: encoding,
    ...optionalTranslationParameter(envelope),
  };
}

export function kirikiri(envelope: LaunchEnvelopeV1): KirikiriParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const startupXp3Path = envelope.targetOptions.startupXp3Path;
  if (startupXp3Path !== null && typeof startupXp3Path !== "string") {invalidRequest();}
  const engineMode = envelope.targetOptions.engineMode ?? "AUTO";
  if (engineMode !== "AUTO" && engineMode !== "KIRIKIRI2" && engineMode !== "KIRIKIRI_Z") {invalidRequest();}
  const overlayRoot = envelope.targetOptions.overlayRoot ?? null;
  if (overlayRoot !== null && typeof overlayRoot !== "string") {invalidRequest();}
  const steamService = envelope.targetOptions.steamService ?? "DISABLED";
  if (steamService !== "DISABLED" && steamService !== "LOCAL") {invalidRequest();}
  let engineArguments: string[];
  try {engineArguments = kirikiriEngineArguments(envelope.targetOptions.engineArguments);}
  catch {invalidRequest();}
  let overlayArchives: string[];
  try {overlayArchives = kirikiriOverlayArchives(envelope.targetOptions.overlayArchives);}
  catch {invalidRequest();}
  return {
    contentDigest: game.contentDigest,
    projectIndexUrl: game.indexUrl,
    runtimeBaseUrl: assetBase(envelope, "kirikiri"),
    startupXp3Path,
    engineMode,
    overlayRoot,
    overlayArchives,
    engineArguments,
    steamService,
    ...optionalTranslationParameter(envelope),
  };
}

export function butterscotch(envelope: LaunchEnvelopeV1): ButterscotchParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  return {
    contentDigest: game.contentDigest,
    sessionId: envelope.session.id,
    projectIndexUrl: game.indexUrl,
    runtimeBaseUrl: assetBase(envelope, "butterscotch"),
  };
}

export function tyranoScript(envelope: LaunchEnvelopeV1): TyranoScriptParameters {
  const game = resource(envelope, "game", "ISOLATED_WEB");
  const overlayRoot = envelope.targetOptions.overlayRoot === undefined ? null : envelope.targetOptions.overlayRoot;
  if (overlayRoot !== null && typeof overlayRoot !== "string") {invalidRequest();}
  return {
    sessionId: envelope.session.id,
    uniqueOrigin: game.origin,
    ...(overlayRoot !== null ? {overlayRoot} : {}),
  };
}

export function j2me(envelope: LaunchEnvelopeV1): J2meParameters {
  const game = resource(envelope, "game", "ROM_BLOB");
  const screenSize = envelope.targetOptions.screenSize;
  if (screenSize !== undefined &&
    (typeof screenSize !== "string" || !(j2meScreenSizes as readonly string[]).includes(screenSize))) {
    invalidRequest();
  }
  const viewport = screenSize === undefined ? null : parseJ2meScreenSize(screenSize as J2meScreenSize);
  return {
    sessionId: envelope.session.id,
    contentDigest: game.sha256,
    jarSizeBytes: game.sizeBytes,
    jarUrl: game.url,
    runtimeBaseUrl: assetBase(envelope, "j2me"),
    ...(viewport ? {viewport} : {}),
  };
}

export function scummvm(envelope: LaunchEnvelopeV1): ScummvmParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const options = envelope.targetOptions;
  if (typeof options.engineId !== "string" || !scummvmLayout.engines.includes(options.engineId)) {invalidRequest();}
  const text = (key: string): string => {if (typeof options[key] !== "string") {invalidRequest();} return options[key];};
  const filename = options.filename;
  if (filename !== null && typeof filename !== "string") {invalidRequest();}
  return {contentDigest: game.contentDigest, projectIndexUrl: game.indexUrl, runtimeBaseUrl: assetBase(envelope, "scummvm"),
    selection: {engineId: text("engineId"), gameId: text("gameId"), root: text("root"), language: text("language"),
      platform: text("platform"), extra: text("extra"), guiOptions: text("guiOptions"), filename}};
}

export function fantasy(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): FantasyParameters {
  const core = envelope.runtime.targetId;
  if (core !== "tic80" && core !== "fake08") {invalidRequest();}
  const game = resource(envelope, "game", "ROM_BLOB");
  return {core, cartSizeBytes: game.sizeBytes, contentDigest: game.sha256, cartUrl: game.url,
    runtimeBaseUrl: envelope.runtime.runtimeBaseUrl, assetIndex};
}

export function wasm4(envelope: LaunchEnvelopeV1): Wasm4Parameters {
  const game = resource(envelope, "game", "WASM4_CART");
  return {
    cartSizeBytes: game.sizeBytes,
    contentDigest: game.sha256,
    cartUrl: game.url,
    runtimeBaseUrl: assetBase(envelope, "wasm4"),
  };
}

function resource<Kind extends RuntimeResourceV1["kind"]>(
  envelope: LaunchEnvelopeV1,
  role: string,
  kind: Kind,
): RuntimeResourceOfKind<Kind> {
  const matches = resources(envelope, role, kind);
  if (matches.length !== 1) {invalidRequest();}
  return matches[0];
}

function optionalResource<Kind extends RuntimeResourceV1["kind"]>(
  envelope: LaunchEnvelopeV1,
  role: string,
  kind: Kind,
) {
  const matches = resources(envelope, role, kind);
  if (matches.length > 1) {invalidRequest();}
  return matches[0] ?? null;
}

function resources<Kind extends RuntimeResourceV1["kind"]>(
  envelope: LaunchEnvelopeV1,
  role: string,
  kind: Kind,
) {
  return envelope.resources.filter(
    (entry): entry is RuntimeResourceOfKind<Kind> => entry.role === role && entry.kind === kind,
  );
}

type RuntimeResourceOfKind<Kind extends RuntimeResourceV1["kind"]> = RuntimeResourceV1 & {kind: Kind};

function fileTreeSource(resourceValue: RuntimeResourceOfKind<"FILE_TREE">): FileTreeSource {
  return {kind: "FILE_TREE", indexUrl: resourceValue.indexUrl};
}

function seekableSource(resourceValue: RuntimeResourceOfKind<"SEEKABLE_BLOB">): SeekableBlobSource {
  return {
    kind: "SEEKABLE_BLOB", rangeRequired: true, sha256: resourceValue.sha256,
    sizeBytes: resourceValue.sizeBytes, url: resourceValue.url,
  };
}

function assetBase(envelope: LaunchEnvelopeV1, directory: string) {
  return `${envelope.runtime.runtimeBaseUrl}assets/${directory}/`;
}

function invalidRequest(): never {throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");}

export function np2kai(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): NP2Parameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  return {disk: {url: game.url, sha256: game.sha256, sizeBytes: game.sizeBytes},
    runtimeBaseUrl: assetBase(envelope, "np2kai"), assetIndex};
}

export function openbor(envelope: LaunchEnvelopeV1): OpenBORParameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  return {pak: {url: game.url, sizeBytes: game.sizeBytes, sha256: game.sha256}, runtimeBaseUrl: assetBase(envelope, "openbor")};
}

export function px68k(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): Px68kParameters {
  const game = resource(envelope, "game", "ROM_BLOB");
  const bios = resource(envelope, "external", "EXTERNAL_FILE_SET");
  return {game, bios: bios.files, runtimeBaseUrl: envelope.runtime.runtimeBaseUrl, assetIndex};
}

export function webmsx(envelope: LaunchEnvelopeV1): WebMSXParameters {
  const game = resource(envelope, "game", "ROM_BLOB");
  return {mediaUrl: game.url, mediaSizeBytes: game.sizeBytes, contentDigest: game.sha256,
    runtimeBaseUrl: assetBase(envelope, "webmsx")};
}

export function psp(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): PSPParameters {
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  return {game: seekableSource(game), projectEntryPath: typeof envelope.targetOptions.projectEntryPath === "string" ? envelope.targetOptions.projectEntryPath : null,
    runtimeBaseUrl: assetBase(envelope, "ppsspp"), assetIndex};
}

export function gbePokemini(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): GBEParameters {
  const game = resource(envelope, "game", "ROM_BLOB"), bios = resource(envelope, "external", "EXTERNAL_FILE_SET");
  return {game, bios: bios.files, runtimeBaseUrl: envelope.runtime.runtimeBaseUrl, assetIndex};
}

export function nxengine(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): NXEngineParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  return {projectIndexUrl: game.indexUrl, contentDigest: game.contentDigest, runtimeBaseUrl: assetBase(envelope, "nxengine"), assetIndex};
}

export function vmrp(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): import("../../vmrp/core.js").VmrpParameters {
  const game = resource(envelope, "game", "ROM_BLOB");
  const profile = envelope.targetOptions.memoryProfile;
  if (profile !== undefined && profile !== "standard" && profile !== "legacy600k") {invalidRequest();}
  return {game, runtimeBaseUrl: assetBase(envelope, "vmrp"), assetIndex, ...(profile ? {memoryProfile: profile} : {})};
}

export function eka2l1(envelope: LaunchEnvelopeV1, assetIndex: AssetIndexV1): import("../../eka2l1/core.js").Eka2l1Parameters {
  const game = resource(envelope, "game", "ROM_BLOB");
  const bios = optionalResource(envelope, "external", "EXTERNAL_FILE_SET");
  const rom = resource(envelope, "rom", "SEEKABLE_BLOB");
  const rofs = optionalResource(envelope, "rofs", "SEEKABLE_BLOB");
  const profileRaw = envelope.targetOptions.deviceProfile ?? "s60v3";
  if (profileRaw !== "s60v3" && profileRaw !== "s60v5") {invalidRequest();}
  const opencRaw = envelope.targetOptions.opencRuntime;
  if (opencRaw !== undefined && typeof opencRaw !== "boolean") {invalidRequest();}
  const qtRaw = envelope.targetOptions.qtRuntime;
  if (qtRaw !== undefined && typeof qtRaw !== "boolean") {invalidRequest();}
  const rotRaw = envelope.targetOptions.rotation ?? "0";
  if (rotRaw !== "0" && rotRaw !== "90" && rotRaw !== "180" && rotRaw !== "270") {invalidRequest();}
  return {
    game,
    bios: bios?.files ?? [],
    rom: seekableSource(rom),
    ...(rofs ? {rofs: seekableSource(rofs)} : {}),
    runtimeBaseUrl: assetBase(envelope, "eka2l1"),
    assetIndex,
    deviceProfile: profileRaw,
    rotation: Number(rotRaw) as 0 | 90 | 180 | 270,
  };
}

export function mame(envelope: LaunchEnvelopeV1): import("../../mame/core.js").MameParameters {
  const target = envelope.runtime.targetId;
  if (target === "mame-arcade") {
    return mameArcade(envelope);
  }
  const machine = target === "mame-apple2" ? "apple2p" : target === "mame-apple2e" ? "apple2e" :
    target === "mame-atom" ? "atom" : target === "mame-pv1000" ? "pv1000" :
    target === "mame-sg1000" ? "sg1000" : target === "mame-coleco" ? "coleco" : null;
  if (!machine) {invalidRequest();}
  const game = resource(envelope, "game", "ROM_BLOB");
  const bios = machine === "pv1000" || machine === "sg1000" ? [] : resource(envelope, "external", "EXTERNAL_FILE_SET").files;
  return {machine, game, bios, runtimeBaseUrl: envelope.runtime.runtimeBaseUrl};
}

import {realliveNlsOptions, type RealLiveNls, type RealLiveParameters} from "../../siglus/reallive-adapter.js";
import {avg32NlsOptions, type Avg32Nls, type Avg32Parameters} from "../../siglus/avg32-adapter.js";

export function siglus(envelope: LaunchEnvelopeV1): import("../../siglus/adapter.js").SiglusParameters {
  const game = resource(envelope, "game", "FILE_TREE"), language = envelope.targetOptions.language;
  if (language !== "original" && language !== "chs") {invalidRequest();}
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "siglus"), language, ...optionalTranslationParameter(envelope)};
}

export function reallive(envelope: LaunchEnvelopeV1): RealLiveParameters {
  const game = resource(envelope, "game", "FILE_TREE"), nls = envelope.targetOptions.nls;
  if (typeof nls !== "string" || !(realliveNlsOptions as readonly string[]).includes(nls)) {invalidRequest();}
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "siglus"), nls: nls as RealLiveNls,
    ...optionalOverlayParameters(envelope), ...optionalTranslationParameter(envelope)};
}

export function avg32(envelope: LaunchEnvelopeV1): Avg32Parameters {
  const game = resource(envelope, "game", "FILE_TREE"), nls = envelope.targetOptions.nls;
  if (typeof nls !== "string" || !(avg32NlsOptions as readonly string[]).includes(nls)) {invalidRequest();}
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "siglus"), nls: nls as Avg32Nls};
}

export function catsystem2(envelope: LaunchEnvelopeV1, storageOwner?: string): import("../../catsystem2/adapter.js").CatSystem2Parameters {
  if (!storageOwner) {throw new Error("PROVIDER_HOST_INVALID");}
  const game = resource(envelope, "game", "FILE_TREE");
  if (game.contentDigest !== envelope.runtime.romHash) {invalidRequest();}
  const overlay = optionalOverlayParameters(envelope);
  const textEncoding = envelope.targetOptions.textEncoding ?? "auto", enginePath = envelope.targetOptions.enginePath;
  const textCodepagePath = envelope.targetOptions.textCodepagePath;
  if (typeof textEncoding !== "string" || !(catSystem2TextEncodings as readonly string[]).includes(textEncoding) ||
    enginePath !== undefined && typeof enginePath !== "string" || textCodepagePath !== undefined && typeof textCodepagePath !== "string" ||
    !game.indexDigest || !/^[a-f0-9]{64}$/u.test(game.indexDigest)) {invalidRequest();}
  return {indexURL: game.indexUrl, contentDigest: game.contentDigest, runtimeBaseURL: assetBase(envelope, "catsystem2_web"),
    indexDigest: game.indexDigest, ...overlay, textEncoding: textEncoding as CatSystem2TextEncoding,
    ...(enginePath !== undefined ? {enginePath} : {}),
    ...(textCodepagePath !== undefined ? {textCodepagePath} : {}),
    ...optionalTranslationParameter(envelope),
    storageNamespace: `${storageOwner}:${envelope.session.purpose}:${catSystem2SaveIdentity(game.contentDigest, overlay.overlayRoot)}`};
}

function mameArcade(envelope: LaunchEnvelopeV1): Extract<import("../../mame/core.js").MameParameters, {arcade: true}> {
  const machine = envelope.targetOptions.machine;
  if (typeof machine !== "string" || !/^[a-z0-9_]{1,32}$/u.test(machine)) {invalidRequest();}
  const game = resource(envelope, "game", "SEEKABLE_BLOB");
  const parents = optionalResource(envelope, "parent", "EXTERNAL_FILE_SET");
  const external = optionalResource(envelope, "external", "EXTERNAL_FILE_SET");
  const media = optionalResource(envelope, "media", "EXTERNAL_FILE_SET");
  return {machine, arcade: true, game, parents: parents?.files ?? [],
    media: media?.files ?? [],
    deviceBios: external?.files ?? [], runtimeBaseUrl: envelope.runtime.runtimeBaseUrl};
}

import {bgiTextEncodings, type BgiParameters} from "../../bgi/adapter.js";
import {ai5TextEncodings, type Ai5Parameters, type Ai5TextEncoding} from "../../ai5/adapter.js";
import {openshiinaTextEncodings, type OpenShiinaParameters} from "../../openshiina/adapter.js";
import {livenyanTextEncodings, type LivenyanParameters} from "../../livenyan/adapter.js";
import {majiroTextEncodings, type MajiroParameters} from "../../majiro/adapter.js";
import {n2systemTextEncodings, type N2SystemParameters} from "../../n2system/adapter.js";
import {nexasTextEncodings, type NexasParameters} from "../../nexas/adapter.js";
import {parseQlieCompatOptions, qlieTextEncodings, type QlieParameters} from "../../qlie/adapter.js";
import {wolfTextEncodings, type WolfParameters} from "../../wolf/adapter.js";
import {
  cmvsEngineProfiles,
  cmvsTextEncodings,
  type CmvsEngineProfile,
  type CmvsParameters,
  type CmvsTextEncoding,
} from "../../cmvs/adapter.js";
import {yurisTextEncodings, type YurisParameters, type YurisTextEncoding} from "../../yuris/adapter.js";
import {systemnnnTextEncodings, type SystemNnnParameters, type SystemNnnTextEncoding} from "../../systemnnn/adapter.js";
import {xsystem4TextEncodings, type Xsystem4Parameters} from "../../xsystem4/adapter.js";
import {fvpTextEncodings, type FvpParameters, type FvpTextEncoding} from "../../fvp/adapter.js";
import {renpyEngineVersions, type RenpyEngineOption} from "../../renpy/engine-detect.js";
import type {RenpyParameters} from "../../renpy/adapter.js";
import {loveEngineVersions, type LoveEngineOption} from "../../love/engine-detect.js";
import type {LoveParameters} from "../../love/adapter.js";

export function bgi(envelope: LaunchEnvelopeV1): BgiParameters {
  return {
    ...textEncodedArchiveParameters(envelope, "ethornell", bgiTextEncodings),
    ...optionalOverlayParameters(envelope),
    ...optionalTranslationParameter(envelope),
  };
}

export function cmvs(envelope: LaunchEnvelopeV1): CmvsParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const textEncoding = envelope.targetOptions.textEncoding ?? "auto";
  const engineProfile = envelope.targetOptions.engineProfile ?? "auto";
  if (typeof textEncoding !== "string" || !(cmvsTextEncodings as readonly string[]).includes(textEncoding)) {invalidRequest();}
  if (typeof engineProfile !== "string" || !(cmvsEngineProfiles as readonly string[]).includes(engineProfile)) {invalidRequest();}
  return {
    projectIndexURL: game.indexUrl, contentDigest: game.contentDigest, runtimeBaseURL: assetBase(envelope, "cmvs"),
    textEncoding: textEncoding as CmvsTextEncoding, engineProfile: engineProfile as CmvsEngineProfile,
    ...optionalTranslationParameter(envelope),
  };
}

export function nativeVn(envelope: LaunchEnvelopeV1): import("../../native-vn/adapter.js").NativeVnParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const core = "softpal";
  const base = {core, projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, core)} as const;
  const overlays = optionalOverlayParameters(envelope);
  const {textEncoding, language} = envelope.targetOptions, soundApi = envelope.targetOptions.soundApi ?? "auto";
  if (textEncoding !== "sjis" && textEncoding !== "gbk" && textEncoding !== "utf8") {invalidRequest();}
  if (language !== "jp" && language !== "cn" && language !== "tc") {invalidRequest();}
  if (soundApi !== "auto" && soundApi !== "combined" && soundApi !== "preloaded") {invalidRequest();}
  return {...base, textEncoding, language, soundApi, ...overlays, ...optionalTranslationParameter(envelope)};
}

export function yuris(envelope: LaunchEnvelopeV1): YurisParameters {
  const game = resource(envelope, "game", "FILE_TREE"), textEncoding = envelope.targetOptions.textEncoding;
  if (typeof textEncoding !== "string" || !(yurisTextEncodings as readonly string[]).includes(textEncoding)) {invalidRequest();}
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "yuris"), textEncoding: textEncoding as YurisTextEncoding,
    ...optionalOverlayParameters(envelope), ...optionalTranslationParameter(envelope)};
}

export function systemnnn(envelope: LaunchEnvelopeV1): SystemNnnParameters {
  const game = resource(envelope, "game", "FILE_TREE"), textEncoding = envelope.targetOptions.textEncoding;
  if (typeof textEncoding !== "string" || !(systemnnnTextEncodings as readonly string[]).includes(textEncoding)) {invalidRequest();}
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "systemnnn"), textEncoding: textEncoding as SystemNnnTextEncoding,
    ...optionalTranslationParameter(envelope)};
}

export function fvp(envelope: LaunchEnvelopeV1): FvpParameters {
  const game = resource(envelope, "game", "FILE_TREE"), textEncoding = envelope.targetOptions.textEncoding;
  if (typeof textEncoding !== "string" || !(fvpTextEncodings as readonly string[]).includes(textEncoding)) {invalidRequest();}
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "rfvp"), textEncoding: textEncoding as FvpTextEncoding,
    ...optionalTranslationParameter(envelope)};
}

export function renpy(envelope: LaunchEnvelopeV1): RenpyParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const engineVersion = envelope.targetOptions.engineVersion ?? "auto";
  if (typeof engineVersion !== "string" || !(renpyEngineVersions as readonly string[]).includes(engineVersion)) {invalidRequest();}
  return {
    projectIndexURL: game.indexUrl, contentDigest: game.contentDigest, runtimeBaseURL: assetBase(envelope, "renpy_web"),
    engineVersion: engineVersion as RenpyEngineOption, ...optionalTranslationParameter(envelope),
  };
}

export function artemis(envelope: LaunchEnvelopeV1): import("../../artemis/adapter.js").ArtemisParameters {
  return {...archiveProjectParameters(envelope, "artemis"), ...optionalTranslationParameter(envelope)};
}

function optionalTranslationParameter(
  envelope: LaunchEnvelopeV1,
): {translation?: import("../../provider/translation-hook.js").TranslationBlobSource} {
  const translation = optionalResource(envelope, "translation", "ROM_BLOB");
  return translation ? {translation: {url: translation.url, sha256: translation.sha256, sizeBytes: translation.sizeBytes}} : {};
}

export function love(envelope: LaunchEnvelopeV1): LoveParameters {
  const game = resource(envelope, "game", "FILE_TREE");
  const engineVersion = envelope.targetOptions.engineVersion ?? "auto";
  if (typeof engineVersion !== "string" || !(loveEngineVersions as readonly string[]).includes(engineVersion)) {
    invalidRequest();
  }
  return {
    projectIndexURL: game.indexUrl,
    contentDigest: game.contentDigest,
    runtimeBaseURL: envelope.runtime.runtimeBaseUrl,
    engineVersion: engineVersion as LoveEngineOption,
  };
}

export function system3(envelope: LaunchEnvelopeV1): import("../../system3/adapter.js").System3Parameters {
  return {...archiveProjectParameters(envelope, "system3"), ...optionalTranslationParameter(envelope)};
}

export function xsystem35(envelope: LaunchEnvelopeV1): import("../../xsystem35/adapter.js").Xsystem35Parameters {
  return {...textEncodedArchiveParameters(envelope, "xsystem35", xsystem4TextEncodings), ...optionalTranslationParameter(envelope)};
}

export function xsystem4(envelope: LaunchEnvelopeV1): Xsystem4Parameters {
  return {...textEncodedArchiveParameters(envelope, "xsystem4", xsystem4TextEncodings), ...optionalTranslationParameter(envelope)};
}

function textEncodedArchiveParameters<T extends string>(
  envelope: LaunchEnvelopeV1,
  assetDir: string,
  allowed: readonly T[],
) {
  const textEncoding = envelope.targetOptions.textEncoding;
  if (typeof textEncoding !== "string" || !(allowed as readonly string[]).includes(textEncoding)) {invalidRequest();}
  return {...archiveProjectParameters(envelope, assetDir), textEncoding: textEncoding as T};
}

function archiveProjectParameters(envelope: LaunchEnvelopeV1, assetDir: string) {
  const game = resource(envelope, "game", "FILE_TREE");
  return {projectIndexURL: game.indexUrl, contentDigest: game.contentDigest, runtimeBaseURL: assetBase(envelope, assetDir)};
}

export function ai5(envelope: LaunchEnvelopeV1): Ai5Parameters {
  const game = resource(envelope, "game", "FILE_TREE"), textEncoding = envelope.targetOptions.textEncoding;
  const textCodepagePath = envelope.targetOptions.textCodepagePath ?? null;
  if (typeof textEncoding !== "string" || !(ai5TextEncodings as readonly string[]).includes(textEncoding)) {invalidRequest();}
  if (textCodepagePath !== null && typeof textCodepagePath !== "string") {invalidRequest();}
  return {
    projectIndexURL: game.indexUrl,
    contentDigest: game.contentDigest,
    runtimeBaseURL: assetBase(envelope, "ai5"),
    textEncoding: textEncoding as Ai5TextEncoding,
    ...optionalOverlayParameters(envelope),
    ...(textCodepagePath !== null ? {textCodepagePath} : {}),
    ...optionalTranslationParameter(envelope),
  };
}

function optionalOverlayParameters(envelope: LaunchEnvelopeV1): {overlayRoot?: string; overlayFontPath?: string} {
  const overlayRoot = envelope.targetOptions.overlayRoot ?? null;
  if (overlayRoot !== null && typeof overlayRoot !== "string") {invalidRequest();}
  const overlayFontPath = envelope.targetOptions.overlayFontPath ?? null;
  if (overlayFontPath !== null && typeof overlayFontPath !== "string") {invalidRequest();}
  return {
    ...(overlayRoot !== null ? {overlayRoot} : {}),
    ...(overlayFontPath !== null ? {overlayFontPath} : {}),
  };
}

export function openshiina(envelope: LaunchEnvelopeV1): OpenShiinaParameters {
  return {
    ...textEncodedArchiveParameters(envelope, "openshiina", openshiinaTextEncodings),
    ...optionalOverlayParameters(envelope),
    ...optionalTranslationParameter(envelope),
  };
}

export function wolf(envelope: LaunchEnvelopeV1): WolfParameters {
  return {
    ...textEncodedArchiveParameters(envelope, "wolf_web", wolfTextEncodings),
    ...optionalOverlayParameters(envelope),
    ...optionalTranslationParameter(envelope),
  };
}

export function livenyan(envelope: LaunchEnvelopeV1): LivenyanParameters {
  const textCodepagePath = envelope.targetOptions.textCodepagePath ?? null;
  if (textCodepagePath !== null && typeof textCodepagePath !== "string") {invalidRequest();}
  return {
    ...textEncodedArchiveParameters(envelope, "livenyan", livenyanTextEncodings),
    ...optionalOverlayParameters(envelope),
    ...(textCodepagePath !== null ? {textCodepagePath} : {}),
    ...optionalTranslationParameter(envelope),
  };
}
export const qlie = (envelope: LaunchEnvelopeV1): QlieParameters => ({...textEncodedArchiveParameters(envelope, "crysirror", qlieTextEncodings), ...optionalOverlayParameters(envelope), ...parseQlieCompatOptions(envelope.targetOptions), ...optionalTranslationParameter(envelope)});
export const n2system = (envelope: LaunchEnvelopeV1): N2SystemParameters => ({...textEncodedArchiveParameters(envelope, "crysirror", n2systemTextEncodings), ...optionalOverlayParameters(envelope), ...optionalTranslationParameter(envelope)});
export const majiro = (envelope: LaunchEnvelopeV1): MajiroParameters => ({...textEncodedArchiveParameters(envelope, "majiro", majiroTextEncodings), ...optionalOverlayParameters(envelope), ...optionalTranslationParameter(envelope)});
export const opennexas = (envelope: LaunchEnvelopeV1): NexasParameters => ({...textEncodedArchiveParameters(envelope, "opennexas", nexasTextEncodings), ...optionalOverlayParameters(envelope), ...optionalTranslationParameter(envelope)});
