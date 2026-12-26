import type {TranslationBlobSource} from "../provider/translation-hook.js";

export type OnsScriptEncoding = "gbk" | "sjis" | "utf8";

export type OnsParameters = {
  runtimeBaseUrl: string;
  contentDigest: string;
  projectIndexUrl: string;
  scriptEncoding: OnsScriptEncoding;
  translation?: TranslationBlobSource | null;
};
