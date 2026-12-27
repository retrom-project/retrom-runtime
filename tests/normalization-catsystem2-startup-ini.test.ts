import {createHash} from "node:crypto";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe, expect, it} from "vitest";
import {openKifArchive, scanCatSystem2Media} from "../scripts/normalization/catsystem2-kif.mjs";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function makeMpegPsStub(tag: string, size = 128): Buffer {
  const buf = Buffer.alloc(size);
  // MPEG-PS pack start code 00 00 01 BA + valid marker bits.
  buf.set([0x00, 0x00, 0x01, 0xba, 0x21, 0x00, 0x01, 0x00, 0x01, 0x80, 0x00, 0x01], 0);
  buf.write(tag, 16, "ascii");
  return buf;
}

function makeAviStub(tag: string, size = 128): Buffer {
  const buf = Buffer.alloc(size);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(size - 8, 4);
  buf.write("AVI ", 8, "ascii");
  buf.write(tag, 16, "ascii");
  return buf;
}

function buildPlainKif(
  entries: Array<{name: string; data: Buffer}>,
  stride: 40 | 72 = 40,
  extraHeaderPad = 0,
): Buffer {
  const nameBytes = stride - 8;
  const headerLen = 8 + entries.length * stride;
  const table = Buffer.alloc(headerLen + extraHeaderPad);
  table.write("KIF\0", 0, "latin1");
  table.writeUInt32LE(entries.length, 4);
  const payloads: Buffer[] = [];
  let offset = headerLen + extraHeaderPad;
  for (let i = 0; i < entries.length; i++) {
    const at = 8 + i * stride;
    const entry = entries[i]!;
    table.write(entry.name, at, Math.min(nameBytes - 1, entry.name.length), "latin1");
    table.writeUInt32LE(offset, at + nameBytes);
    table.writeUInt32LE(entry.data.length, at + nameBytes + 4);
    payloads.push(entry.data);
    offset += entry.data.length;
  }
  return Buffer.concat([table, ...payloads]);
}

async function stageFiles(root: string, filesMap: Record<string, Buffer>) {
  const files = [];
  const locators: Record<string, {path: string; offset: number; sizeBytes: number}> = {};
  for (const [key, data] of Object.entries(filesMap)) {
    const disk = join(root, key);
    await mkdir(join(disk, ".."), {recursive: true});
    await writeFile(disk, data);
    files.push({logicalKey: key, name: key, sizeBytes: data.length, sha256: sha256(data)});
    locators[key] = {path: disk, offset: 0, sizeBytes: data.length};
  }
  return {files, locators};
}

describe("CatSystem2 startup.ini normalization and stride-40 KIF hardening", () => {
  it("rebases split-root startup.ini (including config/startup.ini) and maps [INT] mounts and category aliases", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-startup-ini-"));
    try {
      // Shift_JIS bytes for Japanese comment/title ("テスト" = 83 65 83 58 83 67) alongside #/## comments and backslash dirs.
      const startupIni = Buffer.concat([
        Buffer.from("[APP]\r\ntitle=", "ascii"),
        Buffer.from([0x83, 0x65, 0x83, 0x58, 0x83, 0x67]),
        Buffer.from(
          "\r\n\r\n[INT]\r\n#need04=4\r\n##movie section\r\n" +
            "int05=movpack.int\r\next05=mpg\r\ndir05=sub\\vid\r\n" +
            "int06=veff.int\r\next06=avi\r\ndir06=fx\\veff\r\n" +
            "int26=\r\next26=\r\ndir26=\r\n\r\n[KEYCUSTOMIZE]\r\nint05=ignored.int\r\n",
          "ascii",
        ),
      ]);
      const opMpg = makeMpegPsStub("op-main");
      const edMpg = makeMpegPsStub("ed-loose");
      const patchMpg = makeMpegPsStub("patch-op");
      const patchAvi = makeAviStub("patch-ef");

      for (const startupPath of ["setup/startup.ini", "setup/config/startup.ini"]) {
        const subWork = join(work, startupPath.replaceAll("/", "_"));
        const ctx = await stageFiles(subWork, {
          "game.exe": Buffer.from("MZdummy"),
          [startupPath]: startupIni,
          "setup/movpack.int": buildPlainKif([{name: "op.mpg", data: opMpg}], 40),
          "setup/sub/vid/ed.mpg": edMpg,
          ".retrom/patches/chs/update01.int": buildPlainKif([{name: "op_cn.mpg", data: patchMpg}], 40),
          ".retrom/patches/chs/patch_ef.avi": patchAvi,
        });
        const clips = await scanCatSystem2Media(ctx, "");
        const bySeed = (needle: string) => clips.find(c => c.identitySeed.includes(needle));

        const opClip = bySeed("setup/movpack.int");
        expect(opClip?.sources).toEqual(expect.arrayContaining([
          "movpack.int/op.mpg",
          "movpack/op.mpg",
          "sub/vid/op.mpg",
          "op.mpg",
        ]));
        // Mounted base archive should NOT be treated as an override archive that injects unrelated veff aliases.
        expect(opClip?.sources).not.toContain("veff.int/op.mpg");

        const edClip = bySeed("setup/sub/vid/ed.mpg");
        expect(edClip?.sources).toEqual(expect.arrayContaining([
          "sub/vid/ed.mpg",
          "movpack.int/ed.mpg",
          "ed.mpg",
        ]));

        const patchMpgClip = bySeed("update01.int");
        expect(patchMpgClip?.sources).toEqual(expect.arrayContaining([
          "update01.int/op_cn.mpg",
          "movpack.int/op_cn.mpg",
          "movpack/op_cn.mpg",
          "sub/vid/op_cn.mpg",
        ]));

        const patchAviClip = bySeed("patch_ef.avi");
        expect(patchAviClip?.sources).toEqual(expect.arrayContaining([
          "patch_ef.avi",
          "veff.int/patch_ef.avi",
          "veff/patch_ef.avi",
          "fx/veff/patch_ef.avi",
        ]));
      }
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("loads startup.ini from config.int and gives startup.xml precedence when both exist", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-startup-prec-"));
    try {
      const startupIni = Buffer.from(
        "[INT]\r\nint05=cine.int\r\next05=mpg\r\ndir05=ini_dir\r\n",
        "ascii",
      );
      const startupXml = Buffer.from(
        "<startup><INT><int05><name>movie</name><int>cine.int</int><ext>mpg</ext><dir>xml_dir</dir></int05></INT></startup>",
        "ascii",
      );
      const opMpg = makeMpegPsStub("cine-op");

      // Case 1: startup.ini packed inside config.int
      const ctxArchiveIni = await stageFiles(join(work, "archive-ini"), {
        "cs2.exe": Buffer.from("MZdummy"),
        "config.int": buildPlainKif([{name: "startup.ini", data: startupIni}], 40),
        "cine.int": buildPlainKif([{name: "op.mpg", data: opMpg}], 40),
      });
      const clipsArchiveIni = await scanCatSystem2Media(ctxArchiveIni, "");
      expect(clipsArchiveIni).toHaveLength(1);
      expect(clipsArchiveIni[0]!.sources).toEqual(expect.arrayContaining(["cine.int/op.mpg", "ini_dir/op.mpg"]));

      // Case 2: loose startup.xml + loose startup.ini -> startup.xml wins
      const ctxLooseBoth = await stageFiles(join(work, "loose-both"), {
        "cs2.exe": Buffer.from("MZdummy"),
        "startup.xml": startupXml,
        "startup.ini": startupIni,
        "cine.int": buildPlainKif([{name: "op.mpg", data: opMpg}], 40),
      });
      const clipsLooseBoth = await scanCatSystem2Media(ctxLooseBoth, "");
      expect(clipsLooseBoth[0]!.sources).toContain("xml_dir/op.mpg");
      expect(clipsLooseBoth[0]!.sources).not.toContain("ini_dir/op.mpg");

      // Case 3: config.int/startup.xml + loose startup.ini -> startup.xml still wins
      const ctxMixed = await stageFiles(join(work, "mixed"), {
        "cs2.exe": Buffer.from("MZdummy"),
        "config.int": buildPlainKif([{name: "startup.xml", data: startupXml}], 40),
        "startup.ini": startupIni,
        "cine.int": buildPlainKif([{name: "op.mpg", data: opMpg}], 40),
      });
      const clipsMixed = await scanCatSystem2Media(ctxMixed, "");
      expect(clipsMixed[0]!.sources).toContain("xml_dir/op.mpg");
      expect(clipsMixed[0]!.sources).not.toContain("ini_dir/op.mpg");
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });

  it("hardens 1-entry unencrypted stride-40 KIF detection even when payload bytes at offset 72..79 satisfy stride-72 bounds", async () => {
    const work = await mkdtemp(join(tmpdir(), "retrom-cs2-kif-stride40-"));
    try {
      // Craft a 1-entry stride-40 KIF where file bytes 72..79 (payload offset 24..31)
      // form an in-bounds stride-72 (offset=80, size=100) pair.
      const adversarialPayload = makeMpegPsStub("stride40-adversarial", 256);
      adversarialPayload.writeUInt32LE(80, 24);
      adversarialPayload.writeUInt32LE(100, 28);
      const stride40Tight = buildPlainKif([{name: "op.mpg", data: adversarialPayload}], 40, 0);

      // Also test aligned 1-entry stride-40 (offset=88 like legacy movie.int) with crafted bytes at file 72..79.
      const alignedPayload = makeMpegPsStub("stride40-aligned", 256);
      const stride40Aligned = buildPlainKif([{name: "op.mpg", data: alignedPayload}], 40, 40);
      stride40Aligned.writeUInt32LE(88, 72);
      stride40Aligned.writeUInt32LE(64, 76);

      // Normal 1-entry stride-72 (short name and >32-char name) must keep stride-72.
      const stride72Short = buildPlainKif([{name: "op.mpg", data: makeMpegPsStub("s72-short", 200)}], 72);
      const longName = "very_long_opening_movie_filename_exceeding_32_bytes.mpg";
      const stride72Long = buildPlainKif([{name: longName, data: makeMpegPsStub("s72-long", 200)}], 72);

      const writeAndOpen = async (fileName: string, buf: Buffer) => {
        const path = join(work, fileName);
        await writeFile(path, buf);
        return openKifArchive({path, offset: 0, sizeBytes: buf.length}, buf.length, async () => null);
      };

      const resTight = await writeAndOpen("tight40.int", stride40Tight);
      expect(resTight).not.toBeNull();
      expect(resTight!.entries).toEqual([{name: "op.mpg", offset: 48, size: 256}]);

      const resAligned = await writeAndOpen("aligned40.int", stride40Aligned);
      expect(resAligned).not.toBeNull();
      expect(resAligned!.entries).toEqual([{name: "op.mpg", offset: 88, size: 256}]);

      const res72Short = await writeAndOpen("short72.int", stride72Short);
      expect(res72Short).not.toBeNull();
      expect(res72Short!.entries).toEqual([{name: "op.mpg", offset: 80, size: 200}]);

      const res72Long = await writeAndOpen("long72.int", stride72Long);
      expect(res72Long).not.toBeNull();
      expect(res72Long!.entries).toEqual([{name: longName, offset: 80, size: 200}]);
    } finally {
      await rm(work, {recursive: true, force: true});
    }
  });
});
