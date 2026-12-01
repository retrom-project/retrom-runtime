import {describe, expect, it} from "vitest";
import {hashBytes} from "../runtime/identity.js";
import {encodeRenpyGameSave, isRenpyManualSavePath, isRenpyProgressPath, type RenpySaveEntry} from "./game-save.js";
import {
  applyRootOverlayToFS,
  collectRenpySnapshot,
  computeEntriesRevision,
  RenpyNativeSaves,
  restoreRenpySavesToFS,
  type EmscriptenFS,
  type RenpySaveSnapshot,
} from "./native-saves.js";

const digest = "c".repeat(64);

function makeStoreZip(entries: Array<[string, Uint8Array]>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += local.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const total = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {total.set(p, pos); pos += p.length;}
  return total;
}

function makeFakePng(tag: number): Uint8Array {
  const bytes = new Uint8Array(80);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.fill(tag, 8);
  return bytes;
}

function makeMemFs(): EmscriptenFS {
  const dirs = new Set<string>(["/"]);
  const files = new Map<string, Uint8Array>();
  const norm = (p: string) => p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
  return {
    analyzePath: p => ({exists: dirs.has(norm(p)) || files.has(norm(p))}),
    mkdir: p => {dirs.add(norm(p));},
    writeFile: (p, data) => {files.set(norm(p), data.slice());},
    readFile: p => {
      const data = files.get(norm(p));
      if (!data) {throw new Error(`ENOENT: ${p}`);}
      return data.slice();
    },
    unlink: p => {files.delete(norm(p));},
    isDir: mode => mode === 0o040755,
    isFile: mode => mode === 0o100644,
    stat: p => {
      const k = norm(p);
      if (dirs.has(k)) {return {mode: 0o040755, size: 0};}
      const f = files.get(k);
      if (f) {return {mode: 0o100644, size: f.byteLength};}
      throw new Error(`ENOENT: ${p}`);
    },
    readdir: p => {
      const prefix = norm(p) === "/" ? "/" : `${norm(p)}/`;
      const children = new Set<string>([".", ".."]);
      for (const k of [...dirs, ...files.keys()]) {
        if (k === norm(p) || !k.startsWith(prefix)) {continue;}
        const rest = k.slice(prefix.length);
        const slash = rest.indexOf("/");
        children.add(slash >= 0 ? rest.slice(0, slash) : rest);
      }
      return [...children];
    },
  };
}

function makeSnapshot(entries: RenpySaveEntry[]): RenpySaveSnapshot {
  const sorted = [...entries].sort((a, b) => a[0].localeCompare(b[0]));
  const manualHashes = new Map<string, string>();
  let hasProgress = false;
  for (const [path, bytes] of sorted) {
    if (isRenpyProgressPath(path)) {hasProgress = true;}
    if (isRenpyManualSavePath(path)) {
      manualHashes.set(path, hashBytes(bytes));
    }
  }
  return {entries: sorted, revision: computeEntriesRevision(sorted), hasProgress, manualHashes};
}

describe("RenpyNativeSaves upload interval and screenshot policy", () => {
  it("keeps blocker NO_SAVE for boot/persistent-only writes (zero boot spam)", () => {
    const clock = 1000;
    const ac = new AbortController();
    const saves = new RenpyNativeSaves({identity: digest, restore: null, signal: ac.signal, now: () => clock});
    saves.observeSnapshot(makeSnapshot([["saves/g/persistent", new Uint8Array([1, 2, 3])]]));
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "NO_SAVE"});
  });

  it("coalesces manual save + persistent writes into a single upload and throttles subsequent background churn", async () => {
    let clock = 10_000;
    const ac = new AbortController();
    const saves = new RenpyNativeSaves({
      identity: digest,
      restore: null,
      signal: ac.signal,
      now: () => clock,
      manualCoalesceMs: 500,
      backgroundCooldownMs: 60_000,
    });

    // Player saves slot 1-1: initially BUSY while coalescing
    const snap1 = makeSnapshot([
      ["saves/g/1-1-LT1.save", new Uint8Array([1, 2, 3, 4])],
      ["saves/g/persistent", new Uint8Array([10])],
    ]);
    saves.observeSnapshot(snap1, true);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "BUSY"});

    // 100ms later Ren'Py writes persistent again during the same save action
    clock += 100;
    const snap1b = makeSnapshot([
      ["saves/g/1-1-LT1.save", new Uint8Array([1, 2, 3, 4])],
      ["saves/g/persistent", new Uint8Array([11])],
    ]);
    saves.observeSnapshot(snap1b, false);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "BUSY"});

    // After 500ms coalesce window, exactly ONE upload becomes available
    clock += 500;
    const avail1 = saves.availability(true);
    expect(avail1).toMatchObject({available: true, revision: snap1b.revision});

    const fakeShot = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {type: "image/png"});
    const cp1 = await saves.exportCheckpoint(snap1b, async () => fakeShot);
    expect(cp1.screenshot).toBe(fakeShot);
    saves.acknowledge(cp1);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "UNCHANGED"});

    // Dialogue clicking writes persistent & auto-1 every 2 seconds -> MUST NOT spam server
    for (let i = 1; i <= 10; i++) {
      clock += 2000;
      const bg = makeSnapshot([
        ["saves/g/1-1-LT1.save", new Uint8Array([1, 2, 3, 4])],
        ["saves/g/auto-1-LT1.save", new Uint8Array([i, 99])],
        ["saves/g/persistent", new Uint8Array([11 + i])],
      ]);
      saves.observeSnapshot(bg, false);
      expect(saves.availability(true)).toMatchObject({available: false, blocker: "UNCHANGED"});
    }

    // After 60s background cooldown expires, background sync becomes available with screenshot="UNCHANGED"
    clock += 45_000;
    const bgSnap = makeSnapshot([
      ["saves/g/1-1-LT1.save", new Uint8Array([1, 2, 3, 4])],
      ["saves/g/auto-1-LT1.save", new Uint8Array([10, 99])],
      ["saves/g/persistent", new Uint8Array([21])],
    ]);
    expect(saves.availability(true)).toMatchObject({available: true, revision: bgSnap.revision});
    const cpBg = await saves.exportCheckpoint(bgSnap, async () => fakeShot);
    expect(cpBg.screenshot).toBe("UNCHANGED");
    saves.acknowledge(cpBg);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "UNCHANGED"});
  });

  it("starts UNCHANGED after restoring a previous save bundle", () => {
    const ac = new AbortController();
    const initial: RenpySaveEntry[] = [
      ["saves/g/1-1-LT1.save", new Uint8Array([1, 2, 3])],
      ["saves/g/persistent", new Uint8Array([4, 5])],
    ];
    const encoded = encodeRenpyGameSave(digest, initial);
    const saves = new RenpyNativeSaves({identity: digest, restore: encoded, signal: ac.signal, now: () => 5000});
    saves.observeSnapshot(makeSnapshot(initial), false);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "UNCHANGED"});
  });

  it("throttles a fresh session's first auto-*.save for backgroundCooldownMs and extracts its embedded screenshot", async () => {
    let clock = 5000;
    const ac = new AbortController();
    const saves = new RenpyNativeSaves({
      identity: digest,
      restore: null,
      signal: ac.signal,
      now: () => clock,
      backgroundCooldownMs: 60_000,
    });
    const autoPng = makeFakePng(0x55);
    const autoZip = makeStoreZip([["screenshot.png", autoPng]]);
    const snap = makeSnapshot([
      ["saves/g/auto-1-LT1.save", autoZip],
      ["saves/g/persistent", new Uint8Array([1])],
    ]);
    // 10s after boot: auto-save MUST NOT spam server immediately on first choice/input
    clock += 10_000;
    saves.observeSnapshot(snap, false);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "UNCHANGED"});

    // After 60s cooldown expires, background auto-save becomes available and uses embedded screenshot.png
    clock += 50_000;
    expect(saves.availability(true)).toMatchObject({available: true, revision: snap.revision});
    const cp = await saves.exportCheckpoint(snap, async () => null);
    expect(cp.screenshot).toBeInstanceOf(Blob);
    expect(new Uint8Array(await (cp.screenshot as Blob).arrayBuffer())).toEqual(autoPng);
  });

  it("preserves pending manual delta across in-flight acknowledge and picks the most recently changed slot screenshot", async () => {
    let clock = 10_000;
    const ac = new AbortController();
    const saves = new RenpyNativeSaves({
      identity: digest,
      restore: null,
      signal: ac.signal,
      now: () => clock,
      manualCoalesceMs: 500,
      backgroundCooldownMs: 60_000,
    });

    const pngSlot2 = makeFakePng(0x22);
    const pngSlot1 = makeFakePng(0x11);
    const zip2 = makeStoreZip([["screenshot.png", pngSlot2]]);
    const zip1 = makeStoreZip([["screenshot.png", pngSlot1]]);

    // Player saves Slot 2 first, then saves Slot 1 before ack -> Slot 1's screenshot must win over alphabetical Slot 2
    const snapA = makeSnapshot([["saves/g/1-2-LT1.save", zip2]]);
    saves.observeSnapshot(snapA, true);
    clock += 600;
    const cpA = await saves.exportCheckpoint(snapA, async () => null);

    // While cpA is in flight, player saves Slot 1!
    clock += 100;
    const snapB = makeSnapshot([["saves/g/1-1-LT1.save", zip1], ["saves/g/1-2-LT1.save", zip2]]);
    saves.observeSnapshot(snapB, true);

    // Now cpA ack arrives -> snapB MUST remain a manual delta (NOT suppressed for 60s!)
    clock += 100;
    saves.acknowledge(cpA);
    expect(saves.availability(true)).toMatchObject({available: false, blocker: "BUSY"});
    clock += 500;
    expect(saves.availability(true)).toMatchObject({available: true, revision: snapB.revision});

    const cpB = await saves.exportCheckpoint(snapB, async () => null);
    expect(cpB.screenshot).toBeInstanceOf(Blob);
    expect(new Uint8Array(await (cpB.screenshot as Blob).arrayBuffer())).toEqual(pngSlot1);
  });

  it("captures and restores root-level new files, 0-byte markers, nested overlays, and deletions while ignoring system dirs", () => {
    const fs1 = makeMemFs();
    fs1.mkdir("/home");
    fs1.mkdir("/home/web_user");
    fs1.mkdir("/home/web_user/.renpy");
    fs1.mkdir("/home/web_user/.renpy/ddlc");
    fs1.mkdir("/characters");
    fs1.mkdir("/game");
    fs1.mkdir("/renpy");
    fs1.writeFile("/game/scripts.rpa", new Uint8Array([9, 9]));
    fs1.writeFile("/renpy/loader.py", new Uint8Array([8, 8]));
    fs1.writeFile("/characters/monika.chr", new Uint8Array([1, 2, 3]));
    fs1.writeFile("/characters/sayori.chr", new Uint8Array([4, 5, 6]));

    const initialRootHashes = new Map<string, string>([
      ["characters/monika.chr", hashBytes(new Uint8Array([1, 2, 3]))],
      ["characters/sayori.chr", hashBytes(new Uint8Array([4, 5, 6]))],
    ]);

    // Mutate root: delete sayori.chr, modify monika.chr, create root note & 0-byte marker & nested file, plus manual save
    fs1.unlink("/characters/sayori.chr");
    fs1.writeFile("/characters/monika.chr", new Uint8Array([7, 7, 7]));
    fs1.writeFile("/CAN YOU HEAR ME.txt", new Uint8Array([65, 66]));
    fs1.writeFile("/have a nice weekend!", new Uint8Array(0));
    fs1.mkdir("/characters/sub");
    fs1.writeFile("/characters/sub/note.txt", new Uint8Array([99]));
    fs1.writeFile("/home/web_user/.renpy/ddlc/1-1-LT1.save", new Uint8Array([1, 2, 3, 4]));
    fs1.writeFile("/home/web_user/.renpy/ddlc/_auto-LT1.save", new Uint8Array([9, 9, 9]));

    const snap = collectRenpySnapshot(fs1, initialRootHashes);
    const paths = snap.entries.map(([p]) => p);
    expect(paths).toEqual([
      "deleted/characters/sayori.chr",
      "overlay/CAN YOU HEAR ME.txt",
      "overlay/characters/monika.chr",
      "overlay/characters/sub/note.txt",
      "overlay/have a nice weekend!",
      "saves/ddlc/1-1-LT1.save",
    ]);

    // Restore into a fresh Launch 2 FS
    const encoded = encodeRenpyGameSave(digest, snap.entries);
    const fs2 = makeMemFs();
    fs2.mkdir("/characters");
    fs2.writeFile("/characters/monika.chr", new Uint8Array([1, 2, 3]));
    fs2.writeFile("/characters/sayori.chr", new Uint8Array([4, 5, 6]));
    const saves2 = new RenpyNativeSaves({identity: digest, restore: encoded, signal: new AbortController().signal});
    const ov = restoreRenpySavesToFS(fs2, saves2.restoredEntries!);
    applyRootOverlayToFS(fs2, ov.overlayEntries, ov.deletedRootPaths);

    expect(fs2.analyzePath("/characters/sayori.chr").exists).toBe(false);
    expect(fs2.readFile("/characters/monika.chr")).toEqual(new Uint8Array([7, 7, 7]));
    expect(fs2.readFile("/CAN YOU HEAR ME.txt")).toEqual(new Uint8Array([65, 66]));
    expect(fs2.readFile("/have a nice weekend!")).toEqual(new Uint8Array(0));
    expect(fs2.readFile("/characters/sub/note.txt")).toEqual(new Uint8Array([99]));
    expect(fs2.readFile("/home/web_user/.renpy/ddlc/1-1-LT1.save")).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});
