import {withStartupTask} from "../../provider/startup.js";
import {bindTargetContent} from "../../provider/target-content.js";
import {requireContentSession} from "../../provider/content-inputs.js";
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

type VnMounter = (
  envelope: LaunchEnvelopeV1,
  target: HTMLElement,
  frameWindow: Window,
  restorePayload: Uint8Array | null,
  content: ReturnType<typeof contentOptions>,
  reportExitRequested: RuntimeExitReporter,
  context: BoundMountContext,
) => Promise<MountedRuntimeAdapter>;

const vnAdapterMounters: Readonly<Record<string, VnMounter>> = {
  AI5_WEB: async (e, t, fw, r, c, exit) => (await import("../../ai5/adapter.js")).mountAi5(parameters.ai5(e), t, fw, r, c, exit),
  ARTEMIS_WEB: async (e, t, fw, r, c, exit) => (await import("../../artemis/adapter.js")).mountArtemis(parameters.artemis(e), t, fw, r, c, exit),
  AVG32_WEB: async (e, t, fw, r, c, exit) => (await import("../../siglus/avg32-adapter.js")).mountAvg32(parameters.avg32(e), t, fw, r, c, exit),
  BGI_WEB: async (e, t, fw, r, c, exit) => (await import("../../bgi/adapter.js")).mountBgi(parameters.bgi(e), t, fw, r, c, exit),
  CATSYSTEM2_WEB: async (e, t, fw, r, c, exit, ctx) => (await import("../../catsystem2/adapter.js")).mountCatSystem2(parameters.catsystem2(e, ctx.storageOwner), t, fw, r, c, exit),
  CMVS_WEB: async (e, t, fw, r, c, exit) => (await import("../../cmvs/adapter.js")).mountCmvs(parameters.cmvs(e), t, fw, r, c, exit),
  LIVEMAKER_WEB: async (e, t, fw, r, c, exit) => (await import("../../livenyan/adapter.js")).mountLivenyan(parameters.livenyan(e), t, fw, r, c, exit),
  REALLIVE_WEB: async (e, t, fw, r, c, exit) => (await import("../../siglus/reallive-adapter.js")).mountRealLive(parameters.reallive(e), t, fw, r, c, exit),
  RENPY_WEB: async (e, t, fw, r, c, exit) => (await import("../../renpy/adapter.js")).mountRenpy(parameters.renpy(e), t, fw, r, c, exit),
  RFVP_WEB: async (e, t, fw, r, c, exit) => (await import("../../fvp/adapter.js")).mountFvp(parameters.fvp(e), t, fw, r, c, exit),
  SHIINA_WEB: async (e, t, fw, r, c, exit) => (await import("../../openshiina/adapter.js")).mountOpenShiina(parameters.openshiina(e), t, fw, r, c, exit),
  SIGLUS_WEB: async (e, t, fw, r, c, exit) => (await import("../../siglus/adapter.js")).mountSiglus(parameters.siglus(e), t, fw, r, c, exit),
  SOFTPAL_WEB: async (e, t, fw, r, c, exit) => (await import("../../native-vn/adapter.js")).mountNativeVn(parameters.nativeVn(e), t, fw, r, c, exit),
  SYSTEM3_WEB: async (e, t, fw, r, c, exit) => (await import("../../system3/adapter.js")).mountSystem3(parameters.system3(e), t, fw, r, c, exit),
  SYSTEMNNN_WEB: async (e, t, fw, r, c, exit) => (await import("../../systemnnn/adapter.js")).mountSystemNnn(parameters.systemnnn(e), t, fw, r, c, exit),
  XSYSTEM35_WEB: async (e, t, fw, r, c, exit) => (await import("../../xsystem35/adapter.js")).mountXsystem35(parameters.xsystem35(e), t, fw, r, c, exit),
  XSYSTEM4_WEB: async (e, t, fw, r, c, exit) => (await import("../../xsystem4/adapter.js")).mountXsystem4(parameters.xsystem4(e), t, fw, r, c, exit),
  YURIS_WEB: async (e, t, fw, r, c, exit) => (await import("../../yuris/adapter.js")).mountYuris(parameters.yuris(e), t, fw, r, c, exit),
};

async function mountAdapter(envelope: LaunchEnvelopeV1, target: HTMLElement, input: TargetMountContext): Promise<MountedRuntimeAdapter> {
  const {declaration, adapter} = resolveAdapter(envelope.runtime.targetId);
  const context = bindMountContext(envelope, declaration, input);
  const {frameWindow, restorePayload, reportProgress, reportExitRequested, contentSession} = context;
  const reportFailure = failureReporter(context);
  const vnMounter = vnAdapterMounters[adapter.kind];
  if (vnMounter) {
    return vnMounter(envelope, target, frameWindow, restorePayload, contentOptions(context), reportExitRequested, context);
  }
  switch (adapter.kind) {
  case "NXENGINE_WEB":
    return (await import("../../nxengine/adapter.js")).mountNXEngine(parameters.nxengine(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "VMRP_WEB":
    return (await import("../../vmrp/adapter.js")).mountVmrp(parameters.vmrp(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, reportExitRequested, reportFailure, context.signal, undefined, {...contentOptions(context), touchGamepadEnabled: context.touchGamepadEnabled});
  case "EKA2L1_WEB":
    return (await import("../../eka2l1/adapter.js")).mountEka2l1(parameters.eka2l1(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, reportExitRequested, reportFailure, context.signal, undefined, {...contentOptions(context), renderResolution: context.renderResolution, touchGamepadEnabled: context.touchGamepadEnabled});
  case "OPENBOR_WEB":
    return (await import("../../openbor/adapter.js")).mountOpenBOR(parameters.openbor(envelope), target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, contentOptions(context));
  case "RUFFLE_WEB":
    return (await import("../../ruffle/adapter.js")).mountRuffle(parameters.ruffle(envelope), target, frameWindow, restorePayload, reportProgress, context.signal, undefined, contentOptions(context));
  case "EASYRPG_WEB": {
    const [{mountWithEasyRpgContent}, {mountEasyRpg}] = await Promise.all([
      import("./easyrpg-content.js"),
      import("../../easyrpg/adapter.js"),
    ]);
    return mountWithEasyRpgContent(envelope, frameWindow, requireContentSession(contentSession), requireStartupSignal(context),
      () => mountEasyRpg(parameters.easyRpg(envelope, declaration.implementation), target,
        frameWindow, restorePayload, {signal: requireStartupSignal(context), reportExitRequested, tasks: context.startup}));
  }
  case "MKXP_LIBRETRO_WEB":
    return (await import("../../mkxp/adapter.js")).mountMkxp(parameters.mkxp(envelope, declaration.implementation, context.assetIndex), target,
      restorePayload, undefined, context.onDiagnostic, reportProgress, reportExitRequested,
      {...contentOptions(context), signal: context.signal, onFailure: reportFailure, renderResolution: context.renderResolution});
  case "NATIVE_WEB": {
    const [{mountWithNativeContent}, {mountNativeRpg}] = await Promise.all([
      import("../../native-web/content-bridge.js"),
      import("../../native-web/adapter.js"),
    ]);
    return mountWithNativeContent(envelope, requireFrame(context), requireContentSession(contentSession),
      (loading, pluginFiles, translationOverlay) => mountNativeRpg(parameters.nativeRpg(envelope, declaration.implementation), requireFrame(context),
        restorePayload, reportExitRequested, {loading, signal: context.signal, touchGamepadEnabled: context.touchGamepadEnabled,
          touchStickMode: context.touchStickMode}, pluginFiles, translationOverlay), context.signal, reportFailure);
  }
  case "ONS_YURI_WEB":
    return (await import("../../ons/adapter.js")).mountOnsYuri(parameters.ons(envelope), target, frameWindow, restorePayload, reportProgress, reportExitRequested,
      {...contentOptions(context), signal: context.signal, onFailure: reportFailure});
  case "KIRIKIRI2_WEB":
    return (await import("../../kirikiri/adapter.js")).mountKirikiri2(parameters.kirikiri(envelope), target, frameWindow, restorePayload, reportExitRequested,
      {...contentOptions(context), renderResolution: context.renderResolution}, input.registerStartupSession);
  case "BUTTERSCOTCH_WEB":
    return (await import("../../butterscotch/adapter.js")).mountButterscotch(parameters.butterscotch(envelope), target, frameWindow, restorePayload,
      reportProgress, reportExitRequested, {...contentOptions(context), signal: context.signal});
  case "LOVE_WEB":
    return (await import("../../love/adapter.js")).mountLove(parameters.love(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "WOLF_WEB":
    return (await import("../../wolf/adapter.js")).mountWolf(parameters.wolf(envelope), target, frameWindow, restorePayload, contentOptions(context), reportExitRequested);
  case "TYRANOSCRIPT_WEB": {
    const [{mountWithNativeContent}, {mountTyranoScript}] = await Promise.all([
      import("../../native-web/content-bridge.js"),
      import("../../tyranoscript/adapter.js"),
    ]);
    return mountWithNativeContent(envelope, requireFrame(context), requireContentSession(contentSession),
      (_loading, _pluginFiles, _translationOverlay, textHook) => mountTyranoScript(
        parameters.tyranoScript(envelope), requireFrame(context), restorePayload, reportExitRequested,
        {touchGamepadEnabled: context.touchGamepadEnabled, touchStickMode: context.touchStickMode, ...(textHook ? {textHook} : {})}),
      context.signal, reportFailure);
  }
  case "J2ME_MINIJVM_WEB":
    return (await import("../../j2me/adapter.js")).mountJ2me(parameters.j2me(envelope), target, frameWindow, restorePayload, reportProgress,
      reportExitRequested, reportFailure, context.signal, undefined, input.startup, input.requestStartupInteraction, input.registerStartupSession, {...contentOptions(context), touchGamepadEnabled: context.touchGamepadEnabled});
  case "SCUMMVM_WEB":
    return (await import("../../scummvm/adapter.js")).mountScummvm(parameters.scummvm(envelope), target, frameWindow, restorePayload, reportProgress,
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

async function mountMachineAdapter(kind: string, envelope: LaunchEnvelopeV1, target: HTMLElement, context: BoundMountContext) {
  const {frameWindow, restorePayload, reportProgress} = context;
  const reportFailure = context.reportFailure ?? (() => undefined);
  switch (kind) {
  case "MAME_DYLINK":
    return (await import("../../mame/adapter.js")).mountMame(parameters.mame(envelope), target, frameWindow, restorePayload, {...contentOptions(context), signal: context.signal, reportProgress, onFailure: reportFailure});
  case "GBE_POKEMINI_WEB":
    return (await import("../../gbe-pokemini/adapter.js")).mountGBE(parameters.gbePokemini(envelope, context.assetIndex), target, frameWindow, restorePayload, reportProgress, context.signal, undefined, contentOptions(context));
  case "NP2KAI_WEB":
    return (await import("../../np2kai/adapter.js")).mountNP2(parameters.np2kai(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "PX68K_WEB":
    return (await import("../../px68k/adapter.js")).mountPx68k(parameters.px68k(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "WEBMSX_WEB":
    return (await import("../../webmsx/adapter.js")).mountWebMSX(parameters.webmsx(envelope), target, frameWindow, restorePayload, reportProgress, context.signal, undefined, contentOptions(context));
  case "PPSSPP_WEB":
    return (await import("../../psp/adapter.js")).mountPSP(parameters.psp(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportProgress, reportFailure, context.signal, {}, contentOptions(context));
  case "PCSX2_WEB":
    return (await import("../../pcsx2/adapter.js")).mountPcsx2(parameters.pcsx2(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportFailure, context.signal, undefined, contentOptions(context));
  case "PLAY_WEB":
    return (await import("../../play/adapter.js")).mountPlay(parameters.play(envelope, context.assetIndex), target, frameWindow, restorePayload,
      reportFailure, context.signal, undefined, contentOptions(context));

  case "JSBEEB_WEB":
    return (await import("../../jsbeeb/adapter.js")).mountJsbeeb(parameters.jsbeeb(envelope), target, frameWindow, restorePayload, reportProgress,
      requireContentSession(context.contentSession), context.signal);
  case "APPLE2JS_WEB":
    return (await import("../../apple2js/adapter.js")).mountApple2(parameters.apple2js(envelope), target, frameWindow, restorePayload, reportProgress,
      requireContentSession(context.contentSession), context.signal);
  case "SAMCOUPE_WEB":
    return (await import("../../samcoupe/adapter.js")).mountSamCoupe(parameters.samcoupe(envelope), target, frameWindow, restorePayload, reportProgress,
      contentOptions(context), reportFailure, context.signal);
  case "TIC80_WEB":
  case "FAKE08_WEB":
    return (await import("../../fantasy-console/adapter.js")).mountFantasyConsole(parameters.fantasy(envelope, context.assetIndex), target, frameWindow,
      restorePayload, reportProgress, reportFailure, context.signal, undefined, contentOptions(context));
  case "WASM4_WEB":
    return (await import("../../wasm4/adapter.js")).mountWasm4(parameters.wasm4(envelope), target, frameWindow, restorePayload, reportProgress, undefined, {...contentOptions(context), signal: context.signal});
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
