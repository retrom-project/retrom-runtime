import {mountAi5} from "../../ai5/adapter.js";
import {mountArtemis} from "../../artemis/adapter.js";
import {mountBgi} from "../../bgi/adapter.js";
import {mountLove} from "../../love/adapter.js";
import {withStartupTask} from "../../provider/startup.js";
import {mountWithNativeContent} from "../../native-web/content-bridge.js";
import {mountMame} from "../../mame/adapter.js";
import {bindTargetContent} from "../../provider/target-content.js";
import {requireContentSession} from "../../provider/content-inputs.js";
import {mountGBE} from "../../gbe-pokemini/adapter.js";
import {mountNXEngine} from "../../nxengine/adapter.js";
import {mountVmrp} from "../../vmrp/adapter.js";
import {mountNP2} from "../../np2kai/adapter.js";
import {mountOpenBOR} from "../../openbor/adapter.js";
import {mountPx68k} from "../../px68k/adapter.js";
import {mountWebMSX} from "../../webmsx/adapter.js";
import {mountJsbeeb} from "../../jsbeeb/adapter.js";
import {mountApple2} from "../../apple2js/adapter.js";
import {mountSamCoupe} from "../../samcoupe/adapter.js";
import {mountScummvm} from "../../scummvm/adapter.js";
import {mountRuffle} from "../../ruffle/adapter.js";
import {mountPSP} from "../../psp/adapter.js";
import {mountPlay} from "../../play/adapter.js";

import {mountFantasyConsole} from "../../fantasy-console/adapter.js";
import {mountJ2me} from "../../j2me/adapter.js";
import {mountButterscotch} from "../../butterscotch/adapter.js";
import {mountWithEasyRpgContent} from "./easyrpg-content.js";
import {mountEasyRpg} from "../../easyrpg/adapter.js";
import {mountKirikiri2} from "../../kirikiri/adapter.js";
import {mountMkxp} from "../../mkxp/adapter.js";
import {mountNativeRpg} from "../../native-web/adapter.js";
import {mountOnsYuri} from "../../ons/adapter.js";
import {mountTyranoScript} from "../../tyranoscript/adapter.js";
import {mountWasm4} from "../../wasm4/adapter.js";
import {mountSiglus} from "../../siglus/adapter.js";
import {mountRealLive} from "../../siglus/reallive-adapter.js";
import {mountAvg32} from "../../siglus/avg32-adapter.js";
import {mountSystemNnn} from "../../systemnnn/adapter.js";
import {mountCatSystem2} from "../../catsystem2/adapter.js";
import {mountNativeVn} from "../../native-vn/adapter.js";
import {mountCmvs} from "../../cmvs/adapter.js";
import {mountYuris} from "../../yuris/adapter.js";
import {mountFvp} from "../../fvp/adapter.js";
import {mountRenpy} from "../../renpy/adapter.js";
import {mountOpenShiina} from "../../openshiina/adapter.js";
import {mountSystem3} from "../../system3/adapter.js";
import {mountXsystem35} from "../../xsystem35/adapter.js";
import {mountXsystem4} from "../../xsystem4/adapter.js";
import {mountWolf} from "../../wolf/adapter.js";
import type {MountedRuntimeAdapter, RuntimeExitReporter, RuntimeProgressReporter} from "../../internal-adapter.js";
import type {AssetIndexV1, LaunchEnvelopeV1} from "../../provider/module-api.js";
import {retromRuntimeProviderDefinition} from "./catalog.js";
import * as parameters from "./target-parameters.js";

import type {ContentSessionClient} from "../../content-io/client.js";
export type TargetMountContext = {
  touchGamepadEnabled?: boolean;
  storageOwner?: string;
  touchStickMode?: import("../../provider/module-api.js").RuntimeTouchStickModeV1;
  renderResolution?: import("../../provider/module-api.js").RuntimeRenderResolutionV1;
  startup?: import("../../provider/startup.js").StartupTasks;
  registerStartupSession?: (session: Pick<MountedRuntimeAdapter, "exit">) => void;
  requestStartupInteraction?: (interaction: import("../../provider/module-api.js").RuntimeStartupInteractionV1) => Promise<string>;
  contentSession?: ContentSessionClient | null;
  signal?: AbortSignal;
  reportFailure?: (error: Error) => void;
  assetIndex: AssetIndexV1;
  frame: HTMLIFrameElement | undefined;
  frameWindow: Window;
  restorePayload: Uint8Array | null;
  reportProgress: RuntimeProgressReporter;
  reportExitRequested: RuntimeExitReporter;
  onDiagnostic: (diagnostic: {runtime: string; message: string}) => void;
};

export function mountTargetAdapter(
  envelope: LaunchEnvelopeV1,
  target: HTMLElement,
  input: TargetMountContext,
): Promise<MountedRuntimeAdapter> {
  return withStartupTask(input.startup, "CORE_INITIALIZATION", () => mountAdapter(envelope, target, input), {summary: true});
}

const vnAdapterKinds = new Set([
  "AI5_WEB", "ARTEMIS_WEB", "AVG32_WEB", "CATSYSTEM2_WEB", "CMVS_WEB", "BGI_WEB", "REALLIVE_WEB",
  "RFVP_WEB", "SHIINA_WEB", "YURIS_WEB", "RENPY_WEB", "SIGLUS_WEB", "SOFTPAL_WEB", "SYSTEM3_WEB", "SYSTEMNNN_WEB", "XSYSTEM35_WEB", "XSYSTEM4_WEB",
]);

function mountAdapter(envelope: LaunchEnvelopeV1, target: HTMLElement, input: TargetMountContext): Promise<MountedRuntimeAdapter> {
  const {declaration, adapter} = resolveAdapter(envelope.runtime.targetId);
  const context = bindMountContext(envelope, declaration, input);
  const {frameWindow, restorePayload, reportProgress, reportExitRequested, contentSession} = context;
  const reportFailure = failureReporter(context);
  if (vnAdapterKinds.has(adapter.kind)) {return mountVisualNovelAdapter(adapter.kind, envelope, target, context);}
  switch (adapter.kind) {
  case "NXENGINE_WEB":
    return mountNXEngine(parameters.nxengine(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "VMRP_WEB":
    return mountVmrp(parameters.vmrp(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, reportExitRequested, reportFailure, context.signal, undefined, contentOptions(context));
  case "OPENBOR_WEB":
    return mountOpenBOR(parameters.openbor(envelope), target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, contentOptions(context));
  case "RUFFLE_WEB":
    return mountRuffle(parameters.ruffle(envelope), target, frameWindow, restorePayload, reportProgress, context.signal, undefined, contentOptions(context));
  case "EASYRPG_WEB":
    return mountWithEasyRpgContent(envelope, frameWindow, requireContentSession(contentSession), requireStartupSignal(context),
      () => mountEasyRpg(parameters.easyRpg(envelope, declaration.implementation), target,
        frameWindow, restorePayload, {signal: requireStartupSignal(context), reportExitRequested, tasks: context.startup}));
  case "MKXP_LIBRETRO_WEB":
    return mountMkxp(parameters.mkxp(envelope, declaration.implementation, context.assetIndex), target,
      restorePayload, undefined, context.onDiagnostic, reportProgress, reportExitRequested,
      {...contentOptions(context), signal: context.signal, onFailure: reportFailure, renderResolution: context.renderResolution});
  case "NATIVE_WEB":
    return mountWithNativeContent(envelope, requireFrame(context), requireContentSession(contentSession),
      (loading, pluginFiles, translationOverlay) => mountNativeRpg(parameters.nativeRpg(envelope, declaration.implementation), requireFrame(context),
        restorePayload, reportExitRequested, {loading, signal: context.signal, touchGamepadEnabled: context.touchGamepadEnabled,
          touchStickMode: context.touchStickMode}, pluginFiles, translationOverlay), context.signal, reportFailure);
  case "ONS_YURI_WEB":
    return mountOnsYuri(parameters.ons(envelope), target, frameWindow, restorePayload, reportProgress, reportExitRequested,
      {...contentOptions(context), signal: context.signal, onFailure: reportFailure});
  case "KIRIKIRI2_WEB":
    return mountKirikiri2(parameters.kirikiri(envelope), target, frameWindow, restorePayload, reportExitRequested,
      {...contentOptions(context), renderResolution: context.renderResolution}, input.registerStartupSession);
  case "BUTTERSCOTCH_WEB":
    return mountButterscotch(parameters.butterscotch(envelope), target, frameWindow, restorePayload,
      reportProgress, reportExitRequested, {...contentOptions(context), signal: context.signal});
  case "LOVE_WEB":
    return mountLove(parameters.love(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "WOLF_WEB":
    return mountWolf(parameters.wolf(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "TYRANOSCRIPT_WEB":
    return mountWithNativeContent(envelope, requireFrame(context), requireContentSession(contentSession),
      () => mountTyranoScript(parameters.tyranoScript(envelope), requireFrame(context), restorePayload, reportExitRequested,
        {touchGamepadEnabled: context.touchGamepadEnabled, touchStickMode: context.touchStickMode}),
      context.signal, reportFailure);
  case "J2ME_MINIJVM_WEB":
    return mountJ2me(parameters.j2me(envelope), target, frameWindow, restorePayload, reportProgress,
      reportExitRequested, reportFailure, context.signal, undefined, input.startup, input.requestStartupInteraction, input.registerStartupSession);
  case "SCUMMVM_WEB":
    return mountScummvm(parameters.scummvm(envelope), target, frameWindow, restorePayload, reportProgress,
      reportExitRequested, reportFailure, context.signal, undefined, contentOptions(context));
  default: return mountMachineAdapter(adapter.kind, envelope, target, context);
  }
}

function failureReporter(context: Pick<TargetMountContext, "reportFailure">) {
  return context.reportFailure ?? (() => undefined);
}

function requireFrame(context: Pick<TargetMountContext, "frame">) {
  if (!context.frame) {throw new Error("PROVIDER_HOST_INVALID");}
  return context.frame;
}

function resolveAdapter(targetId: string) {
  const declaration = retromRuntimeProviderDefinition.targets.find((entry) => entry.id === targetId);
  const adapter = retromRuntimeProviderDefinition.adapters.find((entry) => entry.id === declaration?.adapterId);
  if (!declaration || !adapter) {throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");}
  return {declaration, adapter};
}

function mountVisualNovelAdapter(kind: string, envelope: LaunchEnvelopeV1, target: HTMLElement, context: BoundMountContext) {
  const {frameWindow, restorePayload, reportExitRequested} = context;
  switch (kind) {
  case "AI5_WEB":
    return mountAi5(parameters.ai5(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "ARTEMIS_WEB":
    return mountArtemis(parameters.artemis(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "CATSYSTEM2_WEB":
    return mountCatSystem2(parameters.catsystem2(envelope, context.storageOwner), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "SOFTPAL_WEB":
    return mountNativeVn(parameters.nativeVn(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "CMVS_WEB":
    return mountCmvs(parameters.cmvs(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "BGI_WEB":
    return mountBgi(parameters.bgi(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "YURIS_WEB":
    return mountYuris(parameters.yuris(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "RFVP_WEB":
    return mountFvp(parameters.fvp(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "RENPY_WEB":
    return mountRenpy(parameters.renpy(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "SIGLUS_WEB":
    return mountSiglus(parameters.siglus(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "SHIINA_WEB":
    return mountOpenShiina(parameters.openshiina(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "SYSTEM3_WEB":
    return mountSystem3(parameters.system3(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "SYSTEMNNN_WEB":
    return mountSystemNnn(parameters.systemnnn(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "REALLIVE_WEB":
    return mountRealLive(parameters.reallive(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "AVG32_WEB":
    return mountAvg32(parameters.avg32(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "XSYSTEM35_WEB":
    return mountXsystem35(parameters.xsystem35(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "XSYSTEM4_WEB":
    return mountXsystem4(parameters.xsystem4(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  default: throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");
  }
}

function mountMachineAdapter(kind: string, envelope: LaunchEnvelopeV1, target: HTMLElement, context: BoundMountContext) {
  const {frameWindow, restorePayload, reportProgress} = context;
  const reportFailure = context.reportFailure ?? (() => undefined);
  switch (kind) {
  case "MAME_DYLINK":
    return mountMame(parameters.mame(envelope), target, frameWindow, restorePayload, {...contentOptions(context), signal: context.signal, reportProgress, onFailure: reportFailure});
  case "GBE_POKEMINI_WEB":
    return mountGBE(parameters.gbePokemini(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, context.signal, undefined, contentOptions(context));
  case "NP2KAI_WEB":
    return mountNP2(parameters.np2kai(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "PX68K_WEB":
    return mountPx68k(parameters.px68k(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "WEBMSX_WEB":
    return mountWebMSX(parameters.webmsx(envelope), target, frameWindow, restorePayload, reportProgress, context.signal, undefined, contentOptions(context));
  case "PPSSPP_WEB":
    return mountPSP(parameters.psp(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportProgress, reportFailure, context.signal, {}, contentOptions(context));
  case "PLAY_WEB":
    return mountPlay(parameters.play(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportFailure, context.signal, undefined, contentOptions(context));

  case "JSBEEB_WEB":
    return mountJsbeeb(parameters.jsbeeb(envelope), target, frameWindow, restorePayload, reportProgress,
      requireContentSession(context.contentSession), context.signal);
  case "APPLE2JS_WEB":
    return mountApple2(parameters.apple2js(envelope), target, frameWindow, restorePayload, reportProgress,
      requireContentSession(context.contentSession), context.signal);
  case "SAMCOUPE_WEB":
    return mountSamCoupe(parameters.samcoupe(envelope), target, frameWindow, restorePayload, reportProgress,
      contentOptions(context), reportFailure, context.signal);
  case "TIC80_WEB":
  case "FAKE08_WEB":
    return mountFantasyConsole(parameters.fantasy(envelope, context.assetIndex), target, frameWindow,
      restorePayload, reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "WASM4_WEB":
    return mountWasm4(parameters.wasm4(envelope), target, frameWindow, restorePayload, reportProgress, undefined, {...contentOptions(context), signal: context.signal});
  default: throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");
  }
}

type BoundMountContext = Omit<TargetMountContext, "contentSession"> & {
  contentSession: BoundSession | null;
  content: (import("../../provider/content-inputs.js").AdapterContentOptions & {
    contentSession: BoundSession; runtimeBaseURL: string;
  }) | null;
};
type BoundSession = import("../../provider/content-inputs.js").AdapterContentSession & Pick<ContentSessionClient, "createSyncChannel" | "createSyncChannelGroup">;
function bindMountContext(envelope: LaunchEnvelopeV1, declaration: import("../../provider/declarations.js").TargetDeclaration, input: TargetMountContext) {
  const contentSession = input.contentSession ? bindTargetContent(input.contentSession, declaration, input.startup) : null;
  return {...input, contentSession, content: contentSession ? {
    contentSession, assetIndex: input.assetIndex, signal: input.signal, startup: input.startup,
    reportProgress: input.reportProgress, onFailure: failureReporter(input), runtimeBaseURL: envelope.runtime.runtimeBaseUrl,
  } : null};
}

function contentOptions(context: BoundMountContext) {
  if (!context.content) {throw new Error("CONTENT_IO_ABI_MISMATCH");}
  return context.content;
}

function requireStartupSignal(context: {signal?: AbortSignal}): AbortSignal {
  if (!context.signal) {throw new Error("PLAYER_RUNTIME_CONTRACT_INVALID");}
  return context.signal;
}
