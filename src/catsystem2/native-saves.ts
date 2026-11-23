import type {CheckpointAvailability, RuntimeCheckpoint} from "../contract.js";
import {hashBytes} from "../runtime/identity.js";
import type {CatSystem2Engine} from "./core.js";
import {catsystem2GameSaveFormat, decodeCatSystem2GameSave, encodeCatSystem2GameSave} from "./game-save.js";

const save = {dataKind: "PROGRESS", capture: "IN_GAME", restore: "IN_GAME", captureAvailable: false} as const;
const unavailable = () => new Error("RUNTIME_CATSYSTEM2_SAVE_UNAVAILABLE");

export function catSystem2NativeSaves(identity: string, restore: Uint8Array | null, signal: AbortSignal) {
  const gameSave = restore === null ? null : decodeCatSystem2GameSave(restore, identity);
  const exported = new Map<string, {revision: string; order: number}>();
  let acknowledged: string | undefined, lastAck = 0, sequence = 0;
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
      const bytes = encodeCatSystem2GameSave(identity, captured.files);
      const key = hashBytes(bytes);
      exported.set(key, {revision: captured.revision, order: ++sequence});
      if (exported.size > 32) {exported.delete(exported.keys().next().value!);}
      return {format: catsystem2GameSaveFormat, bytes};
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
      }
    },
  };
}
