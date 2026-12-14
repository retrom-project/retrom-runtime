export const np2StateBlockSize = 65536;
const blockSize = np2StateBlockSize;
const headerSize = 52;
export const checkpointLimit = 384 * 1024 * 1024;
const stateLimit = 64 * 1024 * 1024;
const magic = new TextEncoder().encode("NP2STATE");
const invalid = () => new Error("NP2KAI_CHECKPOINT_INVALID");
function identity(value: string) {
  if (!/^[a-f0-9]{64}$/u.test(value)) {throw invalid();}
  return Uint8Array.from(value.match(/../gu) ?? [], part => parseInt(part, 16));
}
function serializeStateBlocks(
  digest: string,
  diskSize: number,
  state: Uint8Array,
  blocks: ReadonlyArray<{offset: number; data: Uint8Array}>,
): Uint8Array {
  if (!state.length || state.length > stateLimit || !Number.isSafeInteger(diskSize) || diskSize < 1) {throw invalid();}
  let size = headerSize + state.length;
  let previous = -1;
  for (const block of blocks) {
    if (!validBlock(block.offset, previous, block.data.length, diskSize)) {throw invalid();}
    previous = block.offset;
    size += 8 + block.data.length;
  }
  if (size > checkpointLimit) {throw invalid();}
  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  bytes.set(magic); bytes.set(identity(digest), 8);
  view.setUint32(40, diskSize, true); view.setUint32(44, state.length, true); view.setUint32(48, blocks.length, true);
  bytes.set(state, headerSize); let cursor = headerSize + state.length;
  for (const block of blocks) {
    view.setUint32(cursor, block.offset, true); view.setUint32(cursor + 4, block.data.length, true);
    bytes.set(block.data, cursor + 8); cursor += 8 + block.data.length;
  }
  return bytes;
}
export function encodeState(digest: string, base: Uint8Array, disk: Uint8Array, state: Uint8Array) {
  if (!base.length || base.length !== disk.length) {throw invalid();}
  const blocks: {offset: number; data: Uint8Array}[] = [];
  for (let offset = 0; offset < base.length; offset += blockSize) {
    const end = Math.min(offset + blockSize, base.length);
    for (let index = offset; index < end; index++) {
      if (base[index] !== disk[index]) {blocks.push({offset, data: disk.subarray(offset, end)}); break;}
    }
  }
  return serializeStateBlocks(digest, base.length, state, blocks);
}
export function encodeOverlayState(
  digest: string,
  diskSize: number,
  dirtyBlocks: ReadonlyMap<number, Uint8Array>,
  state: Uint8Array,
): Uint8Array {
  const blocks = [...dirtyBlocks.entries()]
    .sort(([left], [right]) => left - right)
    .map(([offset, data]) => ({offset, data}));
  return serializeStateBlocks(digest, diskSize, state, blocks);
}
export function decodeOverlayState(bytes: Uint8Array, digest: string, diskSize: number) {
  if (!Number.isSafeInteger(diskSize) || diskSize < 1 || bytes.length < headerSize || bytes.length > checkpointLimit ||
      magic.some((v, i) => bytes[i] !== v) || identity(digest).some((v, i) => bytes[i + 8] !== v)) {throw invalid();}
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const stateSize = view.getUint32(44, true), count = view.getUint32(48, true);
  if (view.getUint32(40, true) !== diskSize || !stateSize || stateSize > stateLimit ||
      headerSize + stateSize > bytes.length || count > Math.ceil(diskSize / blockSize)) {throw invalid();}
  let cursor = headerSize + stateSize, previous = -1;
  const dirtyBlocks = new Map<number, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (cursor + 8 > bytes.length) {throw invalid();}
    const offset = view.getUint32(cursor, true), size = view.getUint32(cursor + 4, true); cursor += 8;
    if (!validBlock(offset, previous, size, diskSize) || cursor + size > bytes.length) {throw invalid();}
    dirtyBlocks.set(offset, bytes.slice(cursor, cursor + size));
    previous = offset; cursor += size;
  }
  if (cursor !== bytes.length) {throw invalid();}
  return {dirtyBlocks, state: bytes.slice(headerSize, headerSize + stateSize)};
}
export function decodeState(bytes: Uint8Array, digest: string, base: Uint8Array) {
  const {dirtyBlocks, state} = decodeOverlayState(bytes, digest, base.length);
  const disk = base.slice();
  for (const [offset, block] of dirtyBlocks) {disk.set(block, offset);}
  return {disk, state};
}

function validBlock(offset: number, previous: number, size: number, diskSize: number) {
  return offset > previous && offset % blockSize === 0 && offset < diskSize && size === Math.min(blockSize, diskSize - offset);
}
