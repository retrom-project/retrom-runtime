import {canonicalPath, isDigest} from "../content-io/source.js";

export const catSystem2TextEncodings = ["auto", "big5", "cp932", "gbk", "utf8"] as const;
export type CatSystem2TextEncoding = (typeof catSystem2TextEncodings)[number];
export const catSystem2TextCodepageBytes = 131072;

export function catSystem2SaveIdentity(contentDigest: string, overlayRoot?: string): string {
  const identity = overlayRoot === undefined ? contentDigest : `${contentDigest}:${overlayRoot}`;
  if (!isCatSystem2SaveIdentity(identity)) {throw new Error("RUNTIME_CATSYSTEM2_SAVE_INVALID");}
  return identity;
}

export function isCatSystem2SaveIdentity(identity: string): boolean {
  if (/^[a-f0-9]{64}$/u.test(identity)) {return true;}
  const root = identity.slice(65);
  return isDigest(identity.slice(0, 64)) && identity[64] === ":" && root.length <= 240 && canonicalPath(root) &&
    root.startsWith(".retrom/patches/");
}
