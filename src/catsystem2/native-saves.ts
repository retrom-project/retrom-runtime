import {sha256} from "@noble/hashes/sha2.js";
import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import {hashBytes} from "../runtime/identity.js";
import type {CatSystem2Engine} from "./core.js";
import {catsystem2GameSaveFormat, decodeCatSystem2GameSave, encodeCatSystem2GameSave, isProgressPath, type CatSystem2SaveFile} from "./game-save.js";

const save = {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false} as const;
const unavailable = () => new Error("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");

function slotSignature(files: readonly CatSystem2SaveFile[]) {
  const hash = sha256.create(), encoder = new TextEncoder();
  const slots = files.filter(file => isProgressPath(file.path)).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const file of slots) {
    hash.update(encoder.encode(`${file.path}\0${file.bytes.byteLength}\0`));
    hash.update(file.bytes);
  }
  return [...hash.digest()].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function catSystem2NativeSaves(identity: string, restore: Uint8Array | null, signal: AbortSignal) {
  const gameSave = restore === null ? null : decodeCatSystem2GameSave(restore, identity);
  const exported = new Map<string, {revision: string; slots: string; order: number}>();
  let acknowledged: string | undefined, acknowledgedSlots = gameSave === null ? "" : slotSignature(gameSave);
  let lastAck = 0, sequence = 0;
  const availability = (engine?: CatSystem2Engine): CheckpointAvailability => {
    if (!engine || signal.aborted) {return {available: false, blocker: "NOT_READY", save};}
    const state = engine.gameSaveStatus();
    if (state.busy) {return {available: false, blocker: "BUSY", save};}
    if (!state.progress) {return {available: false, blocker: "NO_SAVE", save};}
    if (state.revision === acknowledged) {return {available: false, blocker: "UNCHANGED", save};}
    return {available: true, blocker: null, revision: state.revision, save};
  };
  return {
    gameSave, availability,
    restored(engine: CatSystem2Engine) {
      if (gameSave === null) {return;}
      const imported = engine.importedGameSaveRevision;
      if (typeof imported !== "string" || !imported) {throw new Error("RUNTIME_CATSYSTEM2_ABI_MISMATCH");}
      acknowledged = imported;
    },
    async export(engine: CatSystem2Engine): Promise<RuntimeCheckpoint> {
      signal.throwIfAborted();
      if (!availability(engine).available) {throw unavailable();}
      const captured = await engine.exportGameSave({signal});
      signal.throwIfAborted();
      if (!captured || captured.revision === acknowledged) {throw unavailable();}
      const slots = slotSignature(captured.files);
      const unchangedSlots = acknowledgedSlots !== "" && slots === acknowledgedSlots;
      const bytes = encodeCatSystem2GameSave(identity, captured.files);
      const key = hashBytes(bytes);
      exported.set(key, {revision: captured.revision, slots, order: ++sequence});
      if (exported.size > 32) {exported.delete(exported.keys().next().value!);}
      return {format: catsystem2GameSaveFormat, bytes, ...(unchangedSlots ? {screenshot: "UNCHANGED" as const} : {})};
    },
    acknowledge(checkpoint: RuntimeCheckpoint) {
      signal.throwIfAborted();
      if (checkpoint.format !== catsystem2GameSaveFormat) {throw new Error("RUNTIME_CATSYSTEM2_SAVE_INVALID");}
      const key = hashBytes(checkpoint.bytes), captured = exported.get(key);
      if (!captured) {return;}
      exported.delete(key);
      if (captured.order > lastAck) {
        lastAck = captured.order;
        acknowledged = captured.revision;
        acknowledgedSlots = captured.slots;
      }
    },
  };
}
