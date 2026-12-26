export const MAX_DIAGNOSTIC_SNAPSHOT_BYTES = 64 * 1024;
const MAX_DEPTH = 8;
const MAX_KEYS = 128;
const MAX_ARRAY_ITEMS = 200;
const MAX_STRING_CHARS = 2048;
const SNAPSHOT_TIMEOUT_MS = 2000;

type DiagnosticSource = {
  getDiagnosticSnapshot?: () => unknown;
  getDiagnostics?: () => unknown;
  diagnostics?: () => unknown;
};

export function sanitizeDiagnosticSnapshot(
  value: unknown,
  maxBytes = MAX_DIAGNOSTIC_SNAPSHOT_BYTES,
): Record<string, unknown> | null {
  if (!isPlainRecord(value)) {return null;}
  const seen = new WeakSet<object>();
  const sanitized = sanitizeValue(value, 0, seen);
  if (!isPlainRecord(sanitized)) {return null;}
  const json = safeStringify(sanitized);
  if (json === null) {return null;}
  const byteLength = utf8ByteLength(json);
  if (byteLength <= maxBytes) {return sanitized;}
  return {
    truncated: true,
    originalBytes: byteLength,
    maxBytes,
    keys: Object.keys(sanitized).slice(0, 32),
  };
}

export async function readCoreDiagnosticSnapshot(
  source: unknown,
  timeoutMs = SNAPSHOT_TIMEOUT_MS,
): Promise<Record<string, unknown> | null> {
  if (!source || typeof source !== "object") {return null;}
  const candidate = source as DiagnosticSource;
  const method = typeof candidate.getDiagnosticSnapshot === "function"
    ? candidate.getDiagnosticSnapshot
    : typeof candidate.getDiagnostics === "function"
      ? candidate.getDiagnostics
      : typeof candidate.diagnostics === "function"
        ? candidate.diagnostics
        : null;
  if (!method) {return null;}
  try {
    const raw = await withTimeout(Promise.resolve().then(() => Reflect.apply(method, source, [])), timeoutMs);
    return sanitizeDiagnosticSnapshot(raw);
  } catch {
    return null;
  }
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) {return null;}
  if (typeof value === "boolean") {return value;}
  if (typeof value === "number") {return Number.isFinite(value) ? value : null;}
  if (typeof value === "bigint") {return value.toString();}
  if (typeof value === "string") {
    return value.length > MAX_STRING_CHARS ? `${value.slice(0, MAX_STRING_CHARS)}…` : value;
  }
  if (typeof value !== "object") {return undefined;}
  if (depth >= MAX_DEPTH || seen.has(value)) {return null;}
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.slice(0, MAX_ARRAY_ITEMS).map(item => sanitizeValue(item, depth + 1, seen) ?? null);
    }
    if (value instanceof Date) {return value.toISOString();}
    if (value instanceof Error) {return {name: value.name, message: value.message.slice(0, MAX_STRING_CHARS)};}
    return isPlainRecord(value) ? sanitizeRecord(value, depth + 1, seen) : undefined;
  } finally {
    seen.delete(value);
  }
}

function sanitizeRecord(value: Record<string, unknown>, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (count >= MAX_KEYS) {break;}
    const next = sanitizeValue(entry, depth, seen);
    if (next !== undefined) {
      out[key.slice(0, 128)] = next;
      count += 1;
    }
  }
  return out;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {return false;}
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function safeStringify(value: Record<string, unknown>): string | null {
  try {return JSON.stringify(value);} catch {return null;}
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) {return promise;}
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("DIAGNOSTIC_SNAPSHOT_TIMEOUT")), timeoutMs);
    }),
  ]).finally(() => {if (timer !== undefined) {clearTimeout(timer);}});
}
