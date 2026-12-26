import type {FileTreeSource} from "../contract.js";
import type {TranslationBlobSource} from "../provider/translation-hook.js";

export type EasyRpgParameters = {
  sessionId: string;
  engineMode: "rpg2k" | "rpg2k3";
  runtimeBaseUrl: string;
  projectRootUrl: string;
  rtpSource: FileTreeSource | null;
  translation?: TranslationBlobSource | null;
};
