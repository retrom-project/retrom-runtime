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
  startupActivity?: import("../../provider/startup-watchdog.js").StartupActivity;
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
  AI5_WEB: (e, t, fw, r, c, exit) => {const p = parameters.ai5(e); return import("../../ai5/adapter.js").then(m => m.mountAi5(p, t, fw, r, c, exit));},
  ARTEMIS_WEB: (e, t, fw, r, c, exit) => {const p = parameters.artemis(e); return import("../../artemis/adapter.js").then(m => m.mountArtemis(p, t, fw, r, c, exit));},
  AVG32_WEB: (e, t, fw, r, c, exit) => {const p = parameters.avg32(e); return import("../../siglus/avg32-adapter.js").then(m => m.mountAvg32(p, t, fw, r, c, exit));},
  BGI_WEB: (e, t, fw, r, c, exit) => {const p = parameters.bgi(e); return import("../../bgi/adapter.js").then(m => m.mountBgi(p, t, fw, r, c, exit));},
  CATSYSTEM2_WEB: (e, t, fw, r, c, exit, ctx) => {const p = parameters.catsystem2(e, ctx.storageOwner); return import("../../catsystem2/adapter.js").then(m => m.mountCatSystem2(p, t, fw, r, c, exit));},
  CMVS_WEB: (e, t, fw, r, c, exit) => {const p = parameters.cmvs(e); return import("../../cmvs/adapter.js").then(m => m.mountCmvs(p, t, fw, r, c, exit));},
  LIVEMAKER_WEB: (e, t, fw, r, c, exit) => {const p = parameters.livenyan(e); return import("../../livenyan/adapter.js").then(m => m.mountLivenyan(p, t, fw, r, c, exit));},
  MAJIRO_WEB: (e, t, fw, r, c, exit) => {const p = parameters.majiro(e); return import("../../majiro/adapter.js").then(m => m.mountMajiro(p, t, fw, r, c, exit));},
  N2SYSTEM_WEB: (e, t, fw, r, c, exit) => {const p = parameters.n2system(e); return import("../../n2system/adapter.js").then(m => m.mountN2System(p, t, fw, r, c, exit));},
  NEXAS_WEB: (e, t, fw, r, c, exit) => {const p = parameters.opennexas(e); return import("../../nexas/adapter.js").then(m => m.mountOpenNexas(p, t, fw, r, c, exit));},
  QLIE_WEB: (e, t, fw, r, c, exit) => {const p = parameters.qlie(e); return import("../../qlie/adapter.js").then(m => m.mountQlie(p, t, fw, r, c, exit));},
  REALLIVE_WEB: (e, t, fw, r, c, exit) => {const p = parameters.reallive(e); return import("../../siglus/reallive-adapter.js").then(m => m.mountRealLive(p, t, fw, r, c, exit));},
  RENPY_WEB: (e, t, fw, r, c, exit) => {const p = parameters.renpy(e); return import("../../renpy/adapter.js").then(m => m.mountRenpy(p, t, fw, r, c, exit));},
  RFVP_WEB: (e, t, fw, r, c, exit) => {const p = parameters.fvp(e); return import("../../fvp/adapter.js").then(m => m.mountFvp(p, t, fw, r, c, exit));},
  SHIINA_WEB: (e, t, fw, r, c, exit) => {const p = parameters.openshiina(e); return import("../../openshiina/adapter.js").then(m => m.mountOpenShiina(p, t, fw, r, c, exit));},
  SIGLUS_WEB: (e, t, fw, r, c, exit) => {const p = parameters.siglus(e); return import("../../siglus/adapter.js").then(m => m.mountSiglus(p, t, fw, r, c, exit));},
  SOFTPAL_WEB: (e, t, fw, r, c, exit) => {const p = parameters.nativeVn(e); return import("../../native-vn/adapter.js").then(m => m.mountNativeVn(p, t, fw, r, c, exit));},
  SYSTEM3_WEB: (e, t, fw, r, c, exit) => {const p = parameters.system3(e); return import("../../system3/adapter.js").then(m => m.mountSystem3(p, t, fw, r, c, exit));},
  SYSTEMNNN_WEB: (e, t, fw, r, c, exit) => {const p = parameters.systemnnn(e); return import("../../systemnnn/adapter.js").then(m => m.mountSystemNnn(p, t, fw, r, c, exit));},
  XSYSTEM35_WEB: (e, t, fw, r, c, exit) => {const p = parameters.xsystem35(e); return import("../../xsystem35/adapter.js").then(m => m.mountXsystem35(p, t, fw, r, c, exit));},
  XSYSTEM4_WEB: (e, t, fw, r, c, exit) => {const p = parameters.xsystem4(e); return import("../../xsystem4/adapter.js").then(m => m.mountXsystem4(p, t, fw, r, c, exit));},
  YURIS_WEB: (e, t, fw, r, c, exit) => {const p = parameters.yuris(e); return import("../../yuris/adapter.js").then(m => m.mountYuris(p, t, fw, r, c, exit));},
};

function mountAdapter(envelope: LaunchEnvelopeV1, target: HTMLElement, input: TargetMountContext): Promise<MountedRuntimeAdapter> {
  const {declaration, adapter} = resolveAdapter(envelope.runtime.targetId);
  const context = bindMountContext(envelope, declaration, input);
  const {frameWindow, restorePayload, reportProgress, reportExitRequested, contentSession} = context;
  const reportFailure = failureReporter(context);
  const vnMounter = vnAdapterMounters[adapter.kind];
  if (vnMounter) {
    return vnMounter(envelope, target, frameWindow, restorePayload, contentOptions(context), reportExitRequested, context);
  }
  switch (adapter.kind) {
  case "NXENGINE_WEB": {
    const params = parameters.nxengine(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../nxengine/adapter.js").then(m => m.mountNXEngine(params, target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, undefined, content));
  }
  case "VMRP_WEB": {
    const params = parameters.vmrp(envelope, context.assetIndex), content = {...contentOptions(context), touchGamepadEnabled: context.touchGamepadEnabled};
    return import("../../vmrp/adapter.js").then(m => m.mountVmrp(params, target, frameWindow, restorePayload, reportProgress, reportExitRequested, reportFailure, context.signal, undefined, content));
  }
  case "EKA2L1_WEB": {
    const params = parameters.eka2l1(envelope, context.assetIndex), content = {...contentOptions(context), renderResolution: context.renderResolution, touchGamepadEnabled: context.touchGamepadEnabled};
    return import("../../eka2l1/adapter.js").then(m => m.mountEka2l1(params, target, frameWindow, restorePayload, reportProgress, reportExitRequested, reportFailure, context.signal, undefined, content));
  }
  case "OPENBOR_WEB": {
    const params = parameters.openbor(envelope), content = contentOptions(context);
    return import("../../openbor/adapter.js").then(m => m.mountOpenBOR(params, target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, content));
  }
  case "RUFFLE_WEB": {
    const params = parameters.ruffle(envelope), content = contentOptions(context);
    return import("../../ruffle/adapter.js").then(m => m.mountRuffle(params, target, frameWindow, restorePayload, reportProgress, context.signal, undefined, content));
  }
  case "EASYRPG_WEB": {
    const session = requireContentSession(contentSession), signal = requireStartupSignal(context);
    const params = parameters.easyRpg(envelope, declaration.implementation), content = contentOptions(context);
    return Promise.all([import("./easyrpg-content.js"), import("../../easyrpg/adapter.js")]).then(
      ([{mountWithEasyRpgContent}, {mountEasyRpg}]) => mountWithEasyRpgContent(envelope, frameWindow, session, signal,
        () => mountEasyRpg(params, target, frameWindow, restorePayload, {signal, reportExitRequested, tasks: context.startup, content})),
    );
  }
  case "MKXP_LIBRETRO_WEB": {
    const params = parameters.mkxp(envelope, declaration.implementation, context.assetIndex);
    const opts = {...contentOptions(context), signal: context.signal, onFailure: reportFailure, renderResolution: context.renderResolution};
    return import("../../mkxp/adapter.js").then(m => m.mountMkxp(params, target, restorePayload, undefined, context.onDiagnostic, reportProgress, reportExitRequested, opts));
  }
  case "NATIVE_WEB": {
    const frame = requireFrame(context), session = requireContentSession(contentSession);
    const params = parameters.nativeRpg(envelope, declaration.implementation);
    return Promise.all([import("../../native-web/content-bridge.js"), import("../../native-web/adapter.js")]).then(
      ([{mountWithNativeContent}, {mountNativeRpg}]) => mountWithNativeContent(envelope, frame, session,
        (loading, pluginFiles, translationOverlay) => mountNativeRpg(params, frame, restorePayload, reportExitRequested,
          {loading, signal: context.signal, touchGamepadEnabled: context.touchGamepadEnabled, touchStickMode: context.touchStickMode},
          pluginFiles, translationOverlay), context.signal, reportFailure, context.startupActivity),
    );
  }
  case "ONS_YURI_WEB": {
    const params = parameters.ons(envelope), opts = {...contentOptions(context), signal: context.signal, onFailure: reportFailure};
    return import("../../ons/adapter.js").then(m => m.mountOnsYuri(params, target, frameWindow, restorePayload, reportProgress, reportExitRequested, opts));
  }
  case "KIRIKIRI2_WEB": {
    const params = parameters.kirikiri(envelope), opts = {...contentOptions(context), renderResolution: context.renderResolution};
    return import("../../kirikiri/adapter.js").then(m => m.mountKirikiri2(params, target, frameWindow, restorePayload, reportExitRequested, opts, input.registerStartupSession));
  }
  case "BUTTERSCOTCH_WEB": {
    const params = parameters.butterscotch(envelope), opts = {...contentOptions(context), signal: context.signal};
    return import("../../butterscotch/adapter.js").then(m => m.mountButterscotch(params, target, frameWindow, restorePayload, reportProgress, reportExitRequested, opts));
  }
  case "LOVE_WEB": {
    const params = parameters.love(envelope), content = contentOptions(context);
    return import("../../love/adapter.js").then(m => m.mountLove(params, target, frameWindow, restorePayload, content, reportExitRequested));
  }
  case "WOLF_WEB": {
    const params = parameters.wolf(envelope), content = contentOptions(context);
    return import("../../wolf/adapter.js").then(m => m.mountWolf(params, target, frameWindow, restorePayload, content, reportExitRequested));
  }
  case "TYRANOSCRIPT_WEB": {
    const frame = requireFrame(context), session = requireContentSession(contentSession), params = parameters.tyranoScript(envelope);
    return Promise.all([import("../../native-web/content-bridge.js"), import("../../tyranoscript/adapter.js")]).then(
      ([{mountWithNativeContent}, {mountTyranoScript}]) => mountWithNativeContent(envelope, frame, session,
        (loading, _pluginFiles, _translationOverlay, textHook) => mountTyranoScript(params, frame, restorePayload, reportExitRequested,
          {loading, signal: context.signal, touchGamepadEnabled: context.touchGamepadEnabled, touchStickMode: context.touchStickMode, ...(textHook ? {textHook} : {})}),
        context.signal, reportFailure, context.startupActivity),
    );
  }
  case "J2ME_MINIJVM_WEB": {
    const params = parameters.j2me(envelope), opts = {...contentOptions(context), touchGamepadEnabled: context.touchGamepadEnabled};
    return import("../../j2me/adapter.js").then(m => m.mountJ2me(params, target, frameWindow, restorePayload, reportProgress,
      reportExitRequested, reportFailure, context.signal, undefined, input.startup, input.requestStartupInteraction, input.registerStartupSession, opts));
  }
  case "SCUMMVM_WEB": {
    const params = parameters.scummvm(envelope), content = contentOptions(context);
    return import("../../scummvm/adapter.js").then(m => m.mountScummvm(params, target, frameWindow, restorePayload, reportProgress,
      reportExitRequested, reportFailure, context.signal, undefined, content));
  }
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

function mountMachineAdapter(kind: string, envelope: LaunchEnvelopeV1, target: HTMLElement, context: BoundMountContext) {
  const {frameWindow, restorePayload, reportProgress} = context;
  const reportFailure = context.reportFailure ?? (() => undefined);
  switch (kind) {
  case "MAME_DYLINK": {
    const params = parameters.mame(envelope), opts = {...contentOptions(context), signal: context.signal, reportProgress, onFailure: reportFailure};
    return import("../../mame/adapter.js").then(m => m.mountMame(params, target, frameWindow, restorePayload, opts));
  }
  case "GBE_POKEMINI_WEB": {
    const params = parameters.gbePokemini(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../gbe-pokemini/adapter.js").then(m => m.mountGBE(params, target, frameWindow, restorePayload, reportProgress, context.signal, undefined, content));
  }
  case "NP2KAI_WEB": {
    const params = parameters.np2kai(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../np2kai/adapter.js").then(m => m.mountNP2(params, target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, undefined, content));
  }
  case "PX68K_WEB": {
    const params = parameters.px68k(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../px68k/adapter.js").then(m => m.mountPx68k(params, target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, undefined, content));
  }
  case "WEBMSX_WEB": {
    const params = parameters.webmsx(envelope), content = contentOptions(context);
    return import("../../webmsx/adapter.js").then(m => m.mountWebMSX(params, target, frameWindow, restorePayload, reportProgress, context.signal, undefined, content));
  }
  case "PPSSPP_WEB": {
    const params = parameters.psp(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../psp/adapter.js").then(m => m.mountPSP(params, target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, {}, content));
  }
  case "DOLPHIN_WEB": {
    const params = parameters.dolphin(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../dolphin/adapter.js").then(m => m.mountDolphin(params, target, frameWindow, restorePayload, reportFailure, context.signal, undefined, content));
  }
  case "PCSX2_WEB": {
    const params = parameters.pcsx2(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../pcsx2/adapter.js").then(m => m.mountPcsx2(params, target, frameWindow, restorePayload, reportFailure, context.signal, undefined, content));
  }
  case "PLAY_WEB": {
    const params = parameters.play(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../play/adapter.js").then(m => m.mountPlay(params, target, frameWindow, restorePayload, reportFailure, context.signal, undefined, content));
  }
  case "JSBEEB_WEB": {
    const params = parameters.jsbeeb(envelope), session = requireContentSession(context.contentSession);
    return import("../../jsbeeb/adapter.js").then(m => m.mountJsbeeb(params, target, frameWindow, restorePayload, reportProgress, session, context.signal));
  }
  case "APPLE2JS_WEB": {
    const params = parameters.apple2js(envelope), session = requireContentSession(context.contentSession);
    return import("../../apple2js/adapter.js").then(m => m.mountApple2(params, target, frameWindow, restorePayload, reportProgress, session, context.signal));
  }
  case "SAMCOUPE_WEB": {
    const params = parameters.samcoupe(envelope), content = contentOptions(context);
    return import("../../samcoupe/adapter.js").then(m => m.mountSamCoupe(params, target, frameWindow, restorePayload, reportProgress, content, reportFailure, context.signal));
  }
  case "TIC80_WEB":
  case "FAKE08_WEB": {
    const params = parameters.fantasy(envelope, context.assetIndex), content = contentOptions(context);
    return import("../../fantasy-console/adapter.js").then(m => m.mountFantasyConsole(params, target, frameWindow, restorePayload, reportProgress, reportFailure, context.signal, undefined, content));
  }
  case "WASM4_WEB": {
    const params = parameters.wasm4(envelope), opts = {...contentOptions(context), signal: context.signal};
    return import("../../wasm4/adapter.js").then(m => m.mountWasm4(params, target, frameWindow, restorePayload, reportProgress, undefined, opts));
  }
  default: throw new Error("PROVIDER_LAUNCH_REQUEST_INVALID");
  }
}

type BoundMountContext = Omit<TargetMountContext, "contentSession"> & {
  contentSession: BoundSession | null;
  content: (import("../../provider/content-inputs.js").AdapterContentOptions & {
    contentSession: BoundSession; runtimeBaseURL: string;
  }) | null;
};
type BoundSession = import("../../provider/content-inputs.js").AdapterContentSession & Pick<ContentSessionClient, "createSyncChannel" | "createSyncChannelGroup" | "createAsyncChannelGroup">;
function bindMountContext(envelope: LaunchEnvelopeV1, declaration: import("../../provider/declarations.js").TargetDeclaration, input: TargetMountContext) {
  const contentSession = input.contentSession ? bindTargetContent(input.contentSession, declaration, input.startup) : null;
  return {...input, contentSession, content: contentSession ? {
    contentSession, assetIndex: input.assetIndex, signal: input.signal, startup: input.startup, startupActivity: input.startupActivity,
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
