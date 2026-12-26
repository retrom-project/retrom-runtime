// Synthetic PE32 + package builder for the Enigma Virtual Box layout-3 adapter.
// Contains no real loader code: only the connected instruction shapes the
// adapter requires as evidence and independently encoded package records.
import {literals} from "./normalization-enigma-fixture.js";
const u16 = (n: number) => {const b = Buffer.alloc(2); b.writeUInt16LE(n); return b;};
const u32 = (n: number) => {const b = Buffer.alloc(4); b.writeUInt32LE(n); return b;};
const u64 = (n: number) => {const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b;};
const wide = (s: string) => Buffer.from(s + "\0", "utf16le");

export type VirtualFile = {path: string; data: Buffer; flags?: number; fileAction?: number; target?: string; compressed?: boolean};
type Node = {name: string; kind: number; children: Node[]; file?: VirtualFile};

function tree(files: VirtualFile[], root = "%DEFAULT FOLDER%") {
  const top: Node = {name: root, kind: 3, children: []};
  for (const file of files) {
    let parent = top; const parts = file.path.split("/");
    for (const part of parts.slice(0, -1)) {
      let next = parent.children.find(child => child.kind === 3 && child.name === part);
      if (!next) {next = {name: part, kind: 3, children: []}; parent.children.push(next);}
      parent = next;
    }
    parent.children.push({name: parts.at(-1)!, kind: 2, children: [], file});
  }
  return top;
}

/** Layout-1 (inline payloads) or Layout-3 (metadata block then payloads) package. */
export function virtualBoxPackage(files: VirtualFile[], options: {timestamp?: number; layout?: number; root?: string; level?: number} = {}) {
  const layout = options.layout ?? 3;
  const records: Buffer[] = [], payloads: Buffer[] = []; let index = 0, position = 0;
  const encodeStored = (file: VirtualFile) => {
    if (!file.compressed) {return file.data;}
    const chunks: Buffer[] = [], indices: Buffer[] = [];
    let at = Math.ceil(file.data.length / 65536) * 12;
    for (let start = 0; start < file.data.length; start += 65536) {
      const packed = literals(file.data.subarray(start, start + 65536));
      indices.push(Buffer.concat([u64(at), u32(packed.length)])); chunks.push(packed); at += packed.length;
    }
    return Buffer.concat([...indices, ...chunks]);
  };
  const visit = (node: Node, level: number) => {
    const head = Buffer.concat([u32(index++), u32(level), u32(node.children.length), wide(node.name), Buffer.from([node.kind])]);
    if (layout === 1) {
      if (node.kind === 3) {
        const rec = Buffer.concat([head, Buffer.alloc(29)]);
        records.push(u32(rec.length), rec);
      } else if (node.kind === 2) {
        const file = node.file!, stored = encodeStored(file);
        const rec = Buffer.concat([head, Buffer.from([file.flags ?? 0, file.fileAction ?? 0]), u64(file.data.length),
          Buffer.alloc(24), u32(32), Buffer.from([0]), wide(file.target ?? ""), u64(stored.length)]);
        records.push(u32(rec.length), rec, stored);
      } else {records.push(u32(head.length), head);}
    } else if (node.kind === 3) {records.push(head, Buffer.alloc(29));}
    else if (node.kind === 2) {
      const file = node.file!, stored = encodeStored(file);
      records.push(head, Buffer.from([file.flags ?? 0, file.fileAction ?? 0]), u64(file.data.length), Buffer.alloc(24), u32(32), Buffer.from([0]),
        wide(file.target ?? ""), u64(position), u64(stored.length));
      payloads.push(stored); position += stored.length;
    } else {records.push(head);}
    for (const child of node.children) {visit(child, level + 1 === 1 ? 2 : level + 1);}
  };
  const root: Node = {name: "", kind: 0, children: [tree(files, options.root)]};
  const topRec = Buffer.concat([u32(index++), u32(0), u32(1), wide(""), Buffer.from([0])]);
  records.push(...(layout === 1 ? [u32(topRec.length), topRec] : [topRec]));
  visit(root.children[0], options.level ?? 1);
  const metadata = Buffer.concat(records), body = Buffer.concat(payloads);
  const fsSpan = layout === 1 ? metadata.length : 4 + metadata.length + body.length;
  const header = Buffer.alloc(64); Buffer.from("EVB\0", "latin1").copy(header);
  header.writeUInt32LE(64, 4); header.writeDoubleLE(options.timestamp ?? 44000, 8);
  header.writeUInt32LE(1, 16); header.writeUInt32LE(layout, 20);
  header.writeBigUInt64LE(64n, 24); header.writeBigUInt64LE(BigInt(fsSpan), 32);
  return layout === 1 ? Buffer.concat([header, metadata]) : Buffer.concat([header, u32(metadata.length), metadata, body]);
}

function buildPe32ConfigAndInit(masks: string[], internal: Buffer, options: {
  prefix?: string; fullMasks?: boolean; fullMaskReg?: number; fullMaskSizeOffset?: 0x6c | 0x70; evb11?: boolean;
}) {
  const prefix = options.prefix ?? "%DEFAULT FOLDER%\\";
  if (options.fullMasks) {
    const config = Buffer.alloc(160);
    config.writeUInt32LE(masks.length, 152);
    const names = Buffer.concat(masks.map(mask => {
      const full = prefix + mask; return Buffer.concat([u16(full.length), Buffer.from(full, "utf16le")]);
    }));
    const fullSizeOffset = options.fullMaskSizeOffset ?? 0x70;
    config.writeUInt32LE(config.length + names.length, 156);
    config.writeUInt32LE(internal.length, fullSizeOffset);
    const listAdd = options.fullMaskReg === undefined ? [5, 0xa0, 0, 0, 0] : [0x81, 0xc0 | options.fullMaskReg, 0xa0, 0, 0, 0];
    const init = Buffer.from([
      0x0f, 0xb7, 0x40, 6, 0x8d, 4, 0x80, 0x8b, 0x55, 0xf4, 0x8b, 0x94, 0xc2, 0xb4, 0, 0, 0, 0x8b, 0x0d, 0, 0, 0, 0,
      0x8b, 0x84, 0xc2, 0xbc, 0, 0, 0, 0x8b, 0x55, 0xf0, 3, 0x82, 0x9c, 0, 0, 0,
      0x8b, 0x40, fullSizeOffset, 0x8b, 0x80, 0x98, 0, 0, 0, 0x50, ...listAdd, 0xc3,
    ]);
    return {configSection: Buffer.concat([config, names, internal]), init};
  }
  const layout = options.evb11
    ? {len: 0x120, prefOff: 0x10c, cntOff: 0x114, intOff: 0x118, sizeOff: 0x74,
      init: [
        0x0f, 0xb7, 0x40, 6, 0x8d, 4, 0x80, 0x8b, 0x55, 0xf4, 0x8b, 0x94, 0xc2, 0xb4, 0, 0, 0, 0x8b, 0x0d, 0, 0, 0, 0,
        0x8b, 0x84, 0xc2, 0xbc, 0, 0, 0, 0x8b, 0x55, 0xf0, 3, 0x82, 0x18, 0x01, 0, 0,
        0x8b, 0x40, 0x74, 0x8b, 0x80, 0x0c, 0x01, 0, 0, 0x8b, 0x16, 0x89, 0x82, 0xf0, 0, 0, 0,
        5, 0x20, 0x01, 0, 0, 0x8b, 0x80, 0x14, 0x01, 0, 0, 0x50, 0xc3,
      ]}
    : {len: 176, prefOff: 156, cntOff: 164, intOff: 168, sizeOff: 112,
      init: [
        0x0f, 0xb7, 0x40, 6, 0x8d, 4, 0x80, 0x8b, 0x55, 0xf4, 0x8b, 0x94, 0xc2, 0xb4, 0, 0, 0, 0x8b, 0x0d, 0, 0, 0, 0,
        0x8b, 0x84, 0xc2, 0xbc, 0, 0, 0, 0x8b, 0x55, 0xf0, 3, 0x82, 0xa8, 0, 0, 0,
        0x8b, 0x80, 0x9c, 0, 0, 0, 0x8b, 0x16, 0x89, 0x42, 0x70, 5, 0xb0, 0, 0, 0, 0x8b, 0x80, 0xa4, 0, 0, 0, 0x50, 0xc3,
      ]};
  const config = Buffer.alloc(layout.len);
  config.writeUInt32LE(prefix.length, layout.prefOff);
  config.writeUInt32LE(masks.length, layout.cntOff);
  const names = Buffer.concat([Buffer.from(prefix, "utf16le"),
    ...masks.map(mask => Buffer.concat([u16(mask.length), Buffer.from(mask, "utf16le")]))]);
  config.writeUInt32LE(config.length + names.length, layout.intOff);
  config.writeUInt32LE(internal.length, layout.sizeOff);
  return {configSection: Buffer.concat([config, names, internal]), init: Buffer.from(layout.init)};
}

/** PE32 with a TLS callback connected to a loader that reads section[n-2] config. */
export function virtualBoxExecutable(masks: string[], internal: Buffer, options: {
  disconnect?: boolean; prefix?: string; fullMasks?: boolean; fullMaskReg?: number; fullMaskSizeOffset?: 0x6c | 0x70;
  evb11?: boolean; rdata?: Buffer;
} = {}) {
  const imageBase = 0x400000, align = 0x200, sectionRva = (i: number) => 0x1000 * (i + 1);
  // Section 0: headers' TLS directory and callback table; optional rdata; n-2: config; n-1: loader code.
  const {configSection, init} = buildPe32ConfigAndInit(masks, internal, options);
  const loaderSectionIndex = options.rdata ? 3 : 2;
  const initRva = sectionRva(loaderSectionIndex) + 0x100, callbackRva = sectionRva(loaderSectionIndex);
  const loader = Buffer.alloc(0x1200);
  const callback = Buffer.from([0x55, 0x8b, 0xec, 0x33, 0xd2, 0x33, 0xc0, 0xe8, 0, 0, 0, 0, 0xc3]);
  callback.writeInt32LE(initRva - (callbackRva + 12), 8); callback.copy(loader, 0);
  if (options.disconnect) {init[13] = 0xb8;}
  init.copy(loader, 0x100);
  const tls = Buffer.alloc(0x40);
  tls.writeUInt32LE(imageBase + sectionRva(0) + 0x30, 12); tls.writeUInt32LE(imageBase + callbackRva, 0x30);
  const rawSections = options.rdata ? [tls, options.rdata, configSection, loader] : [tls, configSection, loader];
  const sections = rawSections.map(data => Buffer.concat([data, Buffer.alloc((align - data.length % align) % align)]));
  const nt = 0x80, optional = 0xe0, headerSize = options.rdata ? align * 2 : align;
  const head = Buffer.alloc(headerSize); head.write("MZ", 0, "latin1"); head.writeUInt32LE(nt, 60);
  head.writeUInt32LE(0x4550, nt); head.writeUInt16LE(0x14c, nt + 4); head.writeUInt16LE(sections.length, nt + 6); head.writeUInt16LE(optional, nt + 20);
  const opt = nt + 24; head.writeUInt16LE(0x10b, opt); head.writeUInt32LE(initRva, opt + 16); head.writeUInt32LE(imageBase, opt + 28);
  head.writeUInt32LE(16, opt + 92); head.writeUInt32LE(sectionRva(0), opt + 96 + 9 * 8); head.writeUInt32LE(0x18, opt + 100 + 9 * 8);
  let raw = headerSize;
  sections.forEach((data, i) => {
    const at = opt + optional + 40 * i; head.write(".s" + i, at, "latin1");
    head.writeUInt32LE(data.length, at + 8); head.writeUInt32LE(sectionRva(i), at + 12);
    head.writeUInt32LE(data.length, at + 16); head.writeUInt32LE(raw, at + 20);
    head.writeUInt32LE(i === loaderSectionIndex ? 0x60000020 : 0x40000040, at + 36);
    raw += data.length;
  });
  return {bytes: Buffer.concat([head, ...sections]), configRaw: headerSize + sections.slice(0, loaderSectionIndex - 1).reduce((s, b) => s + b.length, 0)};
}

/** PE32+ (x86-64) with a TLS callback connected to a loader reading section[n-2] config. */
export function virtualBoxExecutable64(masks: string[], internal: Buffer, options: {disconnect?: boolean; prefix?: string} = {}) {
  const imageBase = 0x140000000n, align = 0x200, sectionRva = (i: number) => 0x1000 * (i + 1);
  const prefix = options.prefix ?? "%DEFAULT FOLDER%\\";
  const config = Buffer.alloc(192);
  config.writeUInt32LE(masks.length, 184);
  const entries = Buffer.concat(masks.map(mask => {
    const full = prefix + mask;
    return Buffer.concat([u16(full.length), Buffer.from(full, "utf16le")]);
  }));
  const internalOffset = config.length + entries.length;
  config.writeUInt32LE(internalOffset, 188); config.writeUInt32LE(internal.length, 140);
  const configSection = Buffer.concat([config, entries, internal]);
  const callbackRva = sectionRva(2), dispRva = sectionRva(2) + 0x80, attachRva = sectionRva(2) + 0x180, initRva = sectionRva(2) + 0x300;
  const loader = Buffer.alloc(0x1400);
  const callback = Buffer.from([0x48, 0x8d, 0x64, 0x24, 0xd8, 0xe8, 0, 0, 0, 0, 0xc3]);
  callback.writeInt32LE(dispRva - (callbackRva + 10), 6); callback.copy(loader, 0);
  const disp = Buffer.from([0x53, 0xe8, 0, 0, 0, 0, 0xc3]);
  disp.writeInt32LE(attachRva - (dispRva + 6), 2); disp.copy(loader, 0x80);
  const attach = Buffer.from([0x55, 0x48, 0xba, 0, 0, 0, 0, 0, 0, 0, 0, 0xb9, 0, 0, 0, 0, 0xe8, 0, 0, 0, 0, 0xc3]);
  attach.writeInt32LE(initRva - (attachRva + 21), 17); attach.copy(loader, 0x180);
  const init = Buffer.from([
    0x0f, 0xb7, 0x40, 6, 0x48, 0x6b, 0xc0, 0x28, 0x8b, 0x84, 2, 0xc4, 0, 0, 0,
    0x0f, 0xb7, 0x40, 6, 0x48, 0x6b, 0xc0, 0x28, 0x8b, 0x84, 2, 0xcc, 0, 0, 0,
    0x8b, 0x80, 0xbc, 0, 0, 0, 0x8b, 0x80, 0x8c, 0, 0, 0,
    0x48, 0x63, 0x80, 0xb8, 0, 0, 0, 0x48, 0x8d, 0x80, 0xc0, 0, 0, 0, 0xc3]);
  if (options.disconnect) {init[11] = 0xc8;}
  init.copy(loader, 0x300);
  const tls = Buffer.alloc(0x60);
  tls.writeBigUInt64LE(imageBase + BigInt(sectionRva(0) + 0x40), 24);
  tls.writeBigUInt64LE(imageBase + BigInt(callbackRva), 0x40);
  const sections = [tls, configSection, loader].map(data => Buffer.concat([data, Buffer.alloc((align - data.length % align) % align)]));
  const nt = 0x80, optional = 0xf0, headerSize = align;
  const head = Buffer.alloc(headerSize); head.write("MZ", 0, "latin1"); head.writeUInt32LE(nt, 60);
  head.writeUInt32LE(0x4550, nt); head.writeUInt16LE(0x8664, nt + 4); head.writeUInt16LE(sections.length, nt + 6); head.writeUInt16LE(optional, nt + 20);
  const opt = nt + 24; head.writeUInt16LE(0x20b, opt); head.writeUInt32LE(initRva, opt + 16); head.writeBigUInt64LE(imageBase, opt + 24);
  head.writeUInt32LE(16, opt + 108); head.writeUInt32LE(sectionRva(0), opt + 112 + 9 * 8); head.writeUInt32LE(0x28, opt + 116 + 9 * 8);
  let raw = headerSize;
  sections.forEach((data, i) => {
    const at = opt + optional + 40 * i; head.write(".s" + i, at, "latin1");
    head.writeUInt32LE(data.length, at + 8); head.writeUInt32LE(sectionRva(i), at + 12);
    head.writeUInt32LE(data.length, at + 16); head.writeUInt32LE(raw, at + 20); raw += data.length;
  });
  return {bytes: Buffer.concat([head, ...sections]), configRaw: headerSize + sections[0].length};
}
