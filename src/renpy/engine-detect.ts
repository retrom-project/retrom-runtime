export const renpyEngineVersions = ["auto", "renpy7", "renpy8"] as const;
export type RenpyEngineOption = (typeof renpyEngineVersions)[number];
export type ResolvedRenpyEngine = "renpy8" | "renpy7";

export type RenpyManifestEntry = {path: string; size: number};

export function detectRenpyEngineFromPaths(files: readonly RenpyManifestEntry[]): ResolvedRenpyEngine | null {
  const lower = files.map(file => file.path.toLowerCase());
  const hasPy3Lib = lower.some(p =>
    p.startsWith("lib/py3-") ||
    /^game\/cache\/bytecode-3\d+\.rpyb$/u.test(p) ||
    p === "game/cache/py3analysis.rpyb" ||
    /(?:^|\/)python3\d*\.dll$/u.test(p));
  if (hasPy3Lib) {return "renpy8";}

  const hasPy2Lib = lower.some(p =>
    p.startsWith("lib/py2-") ||
    /(?:^|\/)python2\d*\.dll$/u.test(p) ||
    p === "renpy.code" ||
    p === "game/bytecode.rpyb" ||
    p === "game/cache/bytecode.rpyb" ||
    p.startsWith("lib/windows-i686/") ||
    p.startsWith("lib/windows-x86_64/") ||
    p.startsWith("lib/linux-i686/") ||
    p.startsWith("lib/linux-x86_64/"));
  if (hasPy2Lib) {return "renpy7";}

  return null;
}

export function parseRenpyMajorVersion(text: string): number | null {
  const vcMatch = text.match(/\bversion\s*=\s*['"](\d+)\.\d+/u);
  if (vcMatch) {return Number(vcMatch[1]);}
  const tupleMatch = text.match(/\bversion_tuple\s*=\s*\(\s*(\d+)\s*,/u);
  if (tupleMatch) {return Number(tupleMatch[1]);}
  const bannerMatch = text.match(/Ren['’]Py\s+(\d+)\.\d+/u);
  if (bannerMatch) {return Number(bannerMatch[1]);}
  const plainMatch = text.trim().match(/^(\d+)\.\d+/u);
  if (plainMatch) {return Number(plainMatch[1]);}
  return null;
}

export async function resolveRenpyEngine(
  option: RenpyEngineOption,
  files: readonly RenpyManifestEntry[],
  readHead?: (path: string, maxBytes: number) => Promise<Uint8Array>,
): Promise<ResolvedRenpyEngine> {
  if (option === "renpy8" || option === "renpy7") {return option;}
  const structural = detectRenpyEngineFromPaths(files);
  if (structural) {return structural;}

  if (readHead) {
    const byLower = new Map(files.map(file => [file.path.toLowerCase(), file]));
    for (const candidate of ["renpy/vc_version.py", "renpy/__init__.py", "game/script_version.txt"]) {
      const entry = byLower.get(candidate);
      if (!entry || entry.size <= 0) {continue;}
      try {
        const bytes = await readHead(entry.path, Math.min(entry.size, 8192));
        const text = new TextDecoder("utf-8").decode(bytes);
        const major = parseRenpyMajorVersion(text);
        if (major !== null) {return major >= 8 ? "renpy8" : "renpy7";}
      } catch {
        // Fall through to next candidate
      }
    }
  }
  return "renpy8";
}
