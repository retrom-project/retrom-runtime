import {cxFilterFS} from "../kirikiri/normalize.mjs";
import {hxv4} from "../kirikiri/hxv4-normalize.mjs";
import {electronAsar, nwEmbeddedZip} from "./web-containers.mjs";
import {tyranoScriptTpatch} from "./tyranoscript-tpatch.mjs";
import {molebox4} from "./molebox.mjs";
import {molebox2} from "./molebox2.mjs";
import {xmoeResourcePatch} from "./xmoe.mjs";
import {enigmaProtector} from "./enigma.mjs";
import {enigmaVirtualBox} from "./enigma-virtualbox.mjs";
import {artemisMedia} from "./artemis-media.mjs";
import {softpalPatchNormalizer} from "./softpal-patch.mjs";
import {rpgMakerMtool} from "./rpgmaker-mtool.mjs";
import {livemakerCpkNormalizer} from "./livemaker-cpk.mjs";
import {livemakerMedia} from "./livemaker-media.mjs";
import {catsystem2FontPatch} from "./catsystem2-font-patch.mjs";
import {catsystem2Media} from "./catsystem2-media.mjs";
import {majiroMedia} from "./majiro-media.mjs";
import {kirikiriPatchDescriptors} from "./kirikiri-patch-descriptors.mjs";
import {xpckResourcePatch} from "./xpck.mjs";
import {renpyCustomRpa} from "./renpy-rpa.mjs";
import {renpyMedia} from "./renpy-media.mjs";
import {uifPatch} from "./uif-patch.mjs";
import {shiinaWarPatch} from "./shiina-war-patch.mjs";
import {ps2GzipChd} from "./ps2-gzip.mjs";

// Explicit, reviewed host-only registrations. No discovery, game-name dispatch or
// browser imports: adding a format requires only a plugin and this registration.
export const normalizers = Object.freeze([molebox4, molebox2, enigmaProtector, enigmaVirtualBox, xmoeResourcePatch, cxFilterFS, hxv4, xpckResourcePatch, kirikiriPatchDescriptors, electronAsar, nwEmbeddedZip, tyranoScriptTpatch, artemisMedia, softpalPatchNormalizer, rpgMakerMtool, livemakerCpkNormalizer, livemakerMedia, catsystem2FontPatch, catsystem2Media, majiroMedia, renpyCustomRpa, renpyMedia, uifPatch, shiinaWarPatch, ps2GzipChd]);
