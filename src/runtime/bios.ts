import catalog from "./bios-catalog.json" with {type: "json"};
import {runtimeBindings} from "./catalog.js";
import type {RuntimeConfiguration, RuntimeContentFile} from "./types.js";
import {configurationFailure} from "./validation.js";
import {canonicalPath} from "../content-io/source.js";

export type BIOSRequirement = {
  requirementKey: string; coreId: string; providerId: string; targetId: string;
  logicalName: string; required: boolean; condition: string; sizeBytes: number | null;
  md5: string | null; sha256: string | null;
  delivery: "BIOS_BUNDLE" | "EXTERNAL_FILE" | "SEEKABLE_BLOB"; virtualPath: string | null;
  activationOptions: Readonly<Record<string, string>>;
  /**
   * SEEKABLE_BLOB only: the Launch resource role of this file. archiveEntries must all exist in the archive (a trailing
   * slash names a directory), and identify and verify it; an archive holding any archiveExcludes entry is not identified.
   */
  resourceRole?: string; archiveEntries?: readonly string[]; archiveExcludes?: readonly string[];
  members?: readonly {name: string; sizeBytes: number; crc32: string; sha1: string; required: boolean}[];
};

/** Requirements are runtime facts; installation IDs never enter a Game's configuration. */
export function biosCatalog(): BIOSRequirement[] {
  return catalog.flatMap(item => runtimeBindings.filter(binding => binding.coreId === item.coreId &&
    (!("providerID" in item) || binding.providerId === item.providerID) &&
    (!("targetID" in item) || binding.targetId === item.targetID)).map(binding => ({
      requirementKey: "requirementKey" in item ? String(item.requirementKey) : `${binding.providerId}/${binding.targetId}/${item.logicalName}`,
      coreId: item.coreId, providerId: binding.providerId, targetId: binding.targetId,
      logicalName: item.logicalName, required: item.mode !== "OPTIONAL", condition: item.condition,
      sizeBytes: item.sizeBytes, md5: item.md5, sha256: item.sha256,
      delivery: item.delivery as BIOSRequirement["delivery"], virtualPath: publicFirmwarePath(item.virtualPath),
      activationOptions: item.activationOptions as Readonly<Record<string, string>>,
      ...("members" in item ? {members: item.members} : {}),
      ...("resourceRole" in item ? {resourceRole: item.resourceRole} : {}),
      ...("archiveEntries" in item ? {archiveEntries: item.archiveEntries} : {}),
      ...("archiveExcludes" in item ? {archiveExcludes: item.archiveExcludes} : {}),
    })));
}

/** Manifest locations belong to the core FS; resource paths use the public relative grammar. */
function publicFirmwarePath(path: string | null): string | null {
  if (path === null) {return null;}
  const relative = path.startsWith("/") ? path.slice(1) : path;
  if (!canonicalPath(relative)) {configurationFailure("RUNTIME_DECLARATION_INVALID");}
  return relative;
}

export type FirmwareEvidence = {
  psxRegion?: import("./psx.js").PSXRegion | null;
  ps2Region?: import("./ps2.js").PS2Region | null;
};

export function resolveBIOSRequirements(input: {providerId: string; targetId: string; config: RuntimeConfiguration;
  files: readonly RuntimeContentFile[]; firmwareEvidence?: FirmwareEvidence}): BIOSRequirement[] {
  const entry = "entryFile" in input.config.content ? input.config.content.entryFile : null;
  const name = input.files.find(file => file.logicalKey === entry)?.name ?? "";
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
  const psxRegion = input.firmwareEvidence?.psxRegion;
  if (psxRegion !== undefined && psxRegion !== null && !["JP", "US", "EU"].includes(psxRegion)) {
    configurationFailure("RUNTIME_EVIDENCE_INVALID");
  }
  const ps2Region = input.firmwareEvidence?.ps2Region;
  if (ps2Region !== undefined && ps2Region !== null && !["STANDARD", "CN"].includes(ps2Region)) {
    configurationFailure("RUNTIME_EVIDENCE_INVALID");
  }
  return biosCatalog().filter(item => item.providerId === input.providerId && item.targetId === input.targetId &&
    conditionApplies(item.condition, extension, input.config, psxRegion, ps2Region)).map(item =>
    item.condition.startsWith("PSX_REGION_") && !psxRegion ? {...item, required: false} : item);
}

const conditionalExtensions: Readonly<Record<string, readonly string[]>> = {
  SEGA_CD_CONTENT: [".chd", ".cue", ".iso"], PCE_CD_CONTENT: [".chd", ".cue", ".iso"],
  AMIGA_CD32_CONTENT: [".chd", ".iso", ".nrg"],
  AMIGA_COMPUTER_CONTENT: [".adf", ".adz", ".dms", ".ipf", ".hdf", ".hdz", ".lha", ".zip"],
  FDS_CONTENT: [".fds"], GB_CONTENT: [".gb", ".dmg"], GBC_CONTENT: [".gbc"], GBA_CONTENT: [".gba"],
};
function pcsx2BiosProfile(config: RuntimeConfiguration, ps2Region?: import("./ps2.js").PS2Region | null): "US" | "CN" {
  const override = config.cores?.pcsx2?.options?.biosRegion;
  if (override === "cn") {return "CN";}
  if (override === "us") {return "US";}
  return ps2Region === "CN" ? "CN" : "US";
}
function eka2l1ConditionApplies(condition: string, config: RuntimeConfiguration): boolean | null {
  const opts = config.cores?.eka2l1?.options;
  const profile = opts?.deviceProfile === "s60v5" ? "s60v5" : "s60v3";
  if (condition === "EKA2L1_S60V3") {return profile === "s60v3";}
  if (condition === "EKA2L1_S60V5") {return profile === "s60v5";}
  if (condition === "EKA2L1_OPENC") {return opts?.opencRuntime === true || opts?.qtRuntime === true;}
  if (condition === "EKA2L1_QT") {return opts?.qtRuntime === true;}
  return null;
}

function conditionApplies(
  condition: string,
  extension: string,
  config: RuntimeConfiguration,
  psxRegion?: import("./psx.js").PSXRegion | null,
  ps2Region?: import("./ps2.js").PS2Region | null,
): boolean {
  if (["", "SNES_BSX_FIRMWARE", "SNES_SUFAMI_FIRMWARE"].includes(condition)) {return true;}
  if (condition === "RPG_RTP") {return config.content.kind === "RPG_MAKER_PROJECT" && config.content.rtp !== undefined;}
  const extensions = conditionalExtensions[condition];
  if (extensions) {return extensions.includes(extension);}
  if (condition === "GAME_GENIE_ADDON_MODE") {return config.cores?.fceumm?.options?.gameGenie === true;}
  if (condition === "MGBA_SGB_MODEL") {return config.cores?.mgba?.options?.model === "SGB";}
  const eka2l1Match = eka2l1ConditionApplies(condition, config);
  if (eka2l1Match !== null) {return eka2l1Match;}
  if (["PSX_REGION_JP", "PSX_REGION_US", "PSX_REGION_EU"].includes(condition)) {return !psxRegion || condition === `PSX_REGION_${psxRegion}`;}
  if (condition === "PS2_BIOS_US") {return pcsx2BiosProfile(config, ps2Region) === "US";}
  if (condition === "PS2_BIOS_CN") {return pcsx2BiosProfile(config, ps2Region) === "CN";}
  configurationFailure("RUNTIME_DECLARATION_INVALID", {condition});
}

/** File scanning installs only a uniquely identified missing requirement. */
export function identifyBIOSFile(input: {sizeBytes: number; sha256: string; md5: string; name?: string}, requirements: readonly BIOSRequirement[]) {
  return requirements.filter(requirement => (requirement.sizeBytes === null || requirement.sizeBytes === input.sizeBytes) &&
    (requirement.sha256 !== null ? requirement.sha256 === input.sha256 : requirement.md5 !== null && requirement.md5 === input.md5 ||
      requirement.sha256 === null && requirement.md5 === null && input.name === requirement.logicalName));
}

/** Firmware ZIP sets are declared by the matching core DAT, rather than guessed from a filename. */
export function arcadeBIOSRequirements(coreId: string, games: import("./arcade.js").ArcadeCatalog,
  selected?: readonly string[]): BIOSRequirement[] {
  const binding = runtimeBindings.find(item => item.coreId === coreId && item.contentKinds.includes("ARCADE"));
  if (!binding) {return [];}
  return Object.entries(games).filter(([name, machine]) => (machine.bios || machine.device && machine.roms.some(rom => !rom.optional)) && (!selected || selected.includes(name)))
    .map(([name, machine]) => ({requirementKey: `${binding.providerId}/${binding.targetId}/${name}.zip`,
      coreId, providerId: binding.providerId, targetId: binding.targetId, logicalName: `${name}.zip`, required: true,
      condition: "ARCADE_BIOS", sizeBytes: null, md5: null, sha256: null, delivery: "EXTERNAL_FILE" as const,
      virtualPath: coreId === "mame_arcade" ? `content/roms/${name}.zip` : `${name}.zip`, activationOptions: {}, members: machine.roms.map(rom => ({name: rom.name,
        sizeBytes: Number(rom.size), crc32: rom.crc, sha1: rom.sha1 ?? "", required: !rom.optional}))}));
}
