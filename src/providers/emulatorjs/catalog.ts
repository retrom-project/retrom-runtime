import {emulatorContentRequirements, emulatorArcadeDAT, emulatorRequirementAssets, emulatorROMSetSelection} from "./content-requirements.js";
import {arcadeZipFetchPolicy, discRangeFetchPolicy, eagerPolicy, emulatorContentPolicies, emulatorDiscRangeCores, supermodelZipFetchPolicy} from "../../provider/content-policies.js";
import {contentLimits} from "../../content-io/limits.js";
import {providerVersion} from "../../provider/version.js";
import {storageAdapters} from "../../provider/checkpoint-storage.js";
import {
  defineAdapter, defineProvider, defineTarget, type TargetInputDeclaration, type TargetOptionsSchema,
} from "../../provider/declarations.js";

const emulatorJsOptionsSchema = {
  additionalProperties: false,
  properties: {
    dosEntryPath: {format: "safe-path", maxLength: 240, type: ["string", "null"]},
  },
  required: ["dosEntryPath"],
  type: "object",
} as const satisfies TargetOptionsSchema;

const thomsonOptionsSchema = {
  ...emulatorJsOptionsSchema,
  properties: {
    ...emulatorJsOptionsSchema.properties,
    thomsonModel: {type: "string", enum: ["Auto", "MO5", "MO6", "PC128", "TO7", "TO7/70", "TO8", "TO8D", "TO9", "TO9+"]},
  },
} as const satisfies TargetOptionsSchema;

const capabilities = {
  checkpoint: true,
  frameCounter: true,
  pause: true,
  screenshot: true,
  standardGamepad: true,
  volume: true,
};

const adapters = [
  defineAdapter({
    abi: "emulatorjs-state-v1", capabilities,
    checkpoint: {semantics: "INSTANT", readFormats: ["gam4980-state-v2"], writeFormat: "gam4980-state-v2"},
    id: "emulatorjs-gam4980", kind: "EMULATORJS_4_2_3",
  }),
  defineAdapter({
    abi: "emulatorjs-state-v1", capabilities,
    checkpoint: {semantics: "INSTANT", readFormats: ["lavaxemu-state-v1"], writeFormat: "lavaxemu-state-v1"},
    id: "emulatorjs-lavaxemu", kind: "EMULATORJS_4_2_3",
  }),
  defineAdapter({
    abi: "emulatorjs-flycast-state-v1", capabilities,
    checkpoint: {semantics: "INSTANT", readFormats: ["flycast-state-v1"], writeFormat: "flycast-state-v1"},
    id: "emulatorjs-flycast", kind: "EMULATORJS_FLYCAST",
  }),
  defineAdapter({
    abi: "emulatorjs-state-v1", capabilities,
    checkpoint: {semantics: "INSTANT", readFormats: ["emulatorjs-state-v1"], writeFormat: "emulatorjs-state-v1"},
    id: "emulatorjs-4.2.3", kind: "EMULATORJS_4_2_3",
  }),
  defineAdapter({
    abi: "emulatorjs-state-gzip-v1", capabilities,
    checkpoint: {semantics: "INSTANT", readFormats: ["emulatorjs-state-v1"], writeFormat: "emulatorjs-state-v1"},
    id: "emulatorjs-psp", kind: "EMULATORJS_PSP",
  }),
  defineAdapter({
    abi: "emulatorjs-state-v1", capabilities,
    checkpoint: {semantics: "INSTANT", readFormats: ["bsnes-state-v1"], writeFormat: "bsnes-state-v1"},
    id: "emulatorjs-bsnes", kind: "EMULATORJS_4_2_3",
  }),
  defineAdapter({
    abi: "emulatorjs-lutro-native-v1", capabilities,
    checkpoint: {readFormats: ["lutro-native-v1"], writeFormat: "lutro-native-v1", semantics: "GAME_SAVE"},
    id: "emulatorjs-lutro", kind: "EMULATORJS_4_2_3",
  }),
  defineAdapter({
    abi: "emulatorjs-state-v1", capabilities: {...capabilities, checkpoint: false},
    checkpoint: null, id: "emulatorjs-daphne", kind: "EMULATORJS_4_2_3", saveSemantics: "NO_SAVE",
  }),
] as const;

const inputs = [
  {cardinality: "ONE", kind: "ROM_BLOB", optional: false, role: "game"},
  {cardinality: "ONE", kind: "BIOS_BUNDLE", optional: true, role: "bios"},
  {cardinality: "ONE", kind: "EXTERNAL_FILE_SET", optional: true, role: "parent"},
  {cardinality: "ONE", kind: "EXTERNAL_FILE_SET", optional: true, role: "external"},
  {cardinality: "ONE", kind: "EXTERNAL_FILE_SET", optional: true, role: "game-files"},
] as const satisfies readonly TargetInputDeclaration[];

type RuntimeRelease = "4.2.3";
type InputMode = "STANDARD" | "POINTER";
type StartupAction = {
  event: "GAME_START";
  kind: "PRESS_CONTROL";
  delayMs: number;
  player: number;
  control: number;
  durationMs: number;
};

type CoreSource = {
  id: string;
  targetId?: string;
  release: RuntimeRelease;
  coreBundleVersion: string;
  artifactFlavor: "WASM" | "THREAD_WASM" | "OVERRIDE";
  asset: string;
  sizeBytes: number;
  sha256: string;
  artifactSetSha256: string;
  requiresThreads: boolean;
  canvasResizePolicy: "NONE" | "ON_GAME_START_TO_CSS_PIXELS";
  outputSizeLimit: {width: number; height: number} | null;
  defaultOptions: Readonly<Record<string, string>>;
  inputMode: InputMode;
  startupActions: readonly StartupAction[];
  contentKinds: readonly ("SINGLE_FILE" | "DOS_BUNDLE" | "DAPHNE_PROJECT")[];
};

// Replaced with an empty object by formal builds. PFB supplies only verified,
// already-declared candidates; this cannot add targets or change public contracts.
declare const __RETROM_PFB_CORE_INPUTS__: Readonly<Record<string, {
  sha256: string;
  sizeBytes: number;
  artifactSetSha256: string;
  asset?: string;
  requiresThreads?: boolean;
  artifactFlavor?: "WASM" | "THREAD_WASM" | "OVERRIDE";
}>>;

const atari800 = core("atari800", "4.2.3", "atari800-wasm.data", 996285, "6bb6df1de70f4b71e3b382a0a238522b6d0fe7bb860c7e8e8292f055ed46fda5", "716cfb25c012e2ce682608f532b543a423514f7e029027b291fb6b48df189c47", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g4e7fbc73765c-r1", defaultOptions: {keyboardInput: "enabled", atari800_system: "800XL (64K)", atari800_os_xl: "AltirraOS"}});
const genesisPlusGX = core("genesis_plus_gx", "4.2.3", "genesis_plus_gx-wasm.data", 1278689, "3caf013fe2d778f2f112d07d1aa8c98178e47a76148ff87bee1de0eca06099bc", "baf9aa4753a6960df773317a59be71ed38288753cfc627dcd1ab4d8ca076a14f", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g63f0c6870601-r2"});
const flycast = core("flycast", "4.2.3", "flycast-wasm.data", 3515941, "8aeac30c1ac08c7ad39410804d79d5df3086d55138b564e79609b15218cc70b8", "215107a9bf4af4fd96f89d864b0ad927edb6e878616d851417dcf50a56bde814", {artifactFlavor: "OVERRIDE", coreBundleVersion: "1.0", defaultOptions: {reicast_hle_bios: "disabled", reicast_boot_to_bios: "disabled", reicast_internal_resolution: "640x480", reicast_threaded_rendering: "disabled", reicast_alpha_sorting: "per-strip (fast, least accurate)"}});

const cores: readonly CoreSource[] = [
  atari800,
  {...atari800, targetId: "atari800-xegs", defaultOptions: {...atari800.defaultOptions, atari800_system: "XEGS"}},
  core("ardens", "4.2.3", "ardens-wasm.data", 965293, "1b883e1a62ae706dfaef7ab3156bf9c025ed65d65f9502fecb1a1e1c225899e7", "aa223f998ab2f0e5b978aa6c980a948e8f37a9e4c06ee87a4d24e01c9e2d4737", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g661a7dd4febc-r1"}),
  core("freechaf", "4.2.3", "freechaf-wasm.data", 849285, "473218ad1fe7ad1f11cc75233c63a559159f5f2963c40ceddd5934ce77d71342", "17d5d8826d41396878a3a92787078d3463a9436f97d990063997ebddc64e9a5a", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g76c7a84f1f7e-r1"}),
  core("hatarib", "4.2.3", "hatarib-wasm.data", 2530718, "0ceb17f4b4748585e0456fbde3ad23fc91ea5d4bad87e1e8876c5790b72c1e0d", "e07426660c57958568b18addc75034e38bd28cae739148bc7efbcbaf574022ad", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gcceb40a9c054-r1", defaultOptions: {keyboardInput: "enabled"}}),
  core("sameduck", "4.2.3", "sameduck-wasm.data", 859071, "a4e3bc0064e2947119317ce074e4c7b4585e418312e1756705861794e3fc4542", "6c4497a706a8f0d04cdcfbb1d786cded4e9d1d66e21a5664c715f8468fa1771f", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g5619abdb01ce-r1"}),
  core("potator", "4.2.3", "potator-wasm.data", 847829, "30e9c3b6eabe768ae2df0c272463de183bf000f668d1cb3e8c4d207dd3eaa485", "94e8b577640ebb7e86f28682c0f564ce38639b852de68fd35ff2dc8798d4be2e", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g227c5f6f3ce7-r1"}),
  core("supermodel", "4.2.3", "supermodel-wasm.data", 1365425, "5a82e667ba2ac5bd457676ee1b2c22f20944d708267a4b3a2b6b019da533aeb9", "c23423c72e948e85eb339a563df300064ac7b0ec6cf5868d8b8e6a0081991842", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g84bc106b45b2-r3", defaultOptions: {supermodel_emulation_threading: "single", supermodel_resolution: "half", webgl2Enabled: "enabled"}}),
  core("theodore", "4.2.3", "theodore-wasm.data", 1374537, "82139675dfed5dc13116f3babf3938f814da2e10fcf1bdf32f410289b4e3a474", "facce19b44b59fc3882f2dc50173bfc3ff4eeb997d709b74b7c006b3110809ad", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g4d469ce0f71e-r1", defaultOptions: {keyboardInput: "enabled"}}),
  core("gam4980", "4.2.3", "gam4980-wasm.data", 852549, "4b05e77e91c28a87fbf3c71880df2d06fa3dd39dacc587147c29ecaec0a9f791", "f2d8aeca9848f86afdec7cd86d06eebeae4194dd30ac725bd1a1a905bce7957c", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-geeaa531b55e7-r1", defaultOptions: {gam4980_lcd_color: "grey", gam4980_lcd_ghosting: "0"}}),
  core("lavaxemu", "4.2.3", "lavaxemu-wasm.data", 1326404, "c0612461d59895be51775b785638093490f5436e96d26ad08e805f79af6872e5", "9b1f11158ac8a9eb10b73fc537894e8c7689dfe5b7457924e6b16769037cb5af", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g889442eaea39-r1", defaultOptions: {keyboardInput: "enabled"}}),
  core("neocd", "4.2.3", "neocd-wasm.data", 1080566, "3702540c38faab7d3eadae748791364d61e043b16d937b5bbae05c9c0134ec0c", "ae9dddaebf459deb11ab689c69b4f964efbf560e73a51788d9095cf24f8fec7c", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g3118c6901787-r1", defaultOptions: {neocd_region: "Japan", neocd_cdspeedhack: "On", neocd_loadskip: "On"}}),
  core("uzem", "4.2.3", "uzem-wasm.data", 852642, "c9f0e7d66f00fdb51c82b81c1d20269689b87e7f68d82267c31e2c03a54b221c", "6cba9cc2c184cb56033f76af19c911e79d5355aa6a0afa1b25b949ff962af123", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gd991ee94547c-r1"}),
  core("o2em", "4.2.3", "o2em-wasm.data", 905816, "051bc1b257966ef15bc255df3ea70aadec8a25a4ddb0b846a3f399db1859479d", "502ca7b9f5ed3fdedf01d98b3b5d8bce85eee79f47b01c46dc8d1f40fb06c42b", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g679d6fec0496-r2", defaultOptions: {keyboardInput: "enabled", o2em_bios: "o2rom.bin"}}),
  core("81", "4.2.3", "81-wasm.data", 888668, "b78716a9566f7b31ad82f3d3250ba882af284294df4ec84b80012906aa1da417", "01c76aa09d95022d001e16f80e8ff32c0a62088da9445c6b321be06872943cf2", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g86decf3ee61e-r1", defaultOptions: {keyboardInput: "enabled", "81_joypad_b": "new line"}}),
  flycast,
  {...flycast, targetId: "flycast-atomiswave"},
  {...flycast, targetId: "flycast-naomi"},
  {...flycast, targetId: "flycast-naomi2"},

  core("a5200", "4.2.3", "a5200-wasm.data", 881560, "c82476478d6b70b9da80cccc27ca06a5fd85acf7cdd5643f230cc4d6777990ef", "c402648f858a8a566b39c8d0949470eeeda5f0346b8dfc6228dad312a0af295d"),
  core("azahar", "4.2.3", "azahar-thread-wasm.data", 3973806, "fb1d057cf55680d46a538d7368b41cd9f3418d77243a941c633fc046693d7def", "f15c560df7dc5038d0e8026b45f6ab05e11bb8a5cacbb801059e81e4db586a97", {inputMode: "POINTER", defaultOptions: {webgl2Enabled: "enabled"}}),
  core("beetle_vb", "4.2.3", "beetle_vb-wasm.data", 858313, "3db727a78b6a6551a4024c273069eb39c8e8f33aa78ef16a073ed7460f6ce692", "71604fbf1001fc5d053b08ce5f8396a1da456f176a0b3106eff08f7cac3e5986"),
  core("bsnes", "4.2.3", "bsnes-wasm.data", 1226327, "c0384975cf12d2227ccf31a03966ebf677c63fef44fc0852ef574efa2673fec1", "91994d91c9d828d8179936ada920d64b7a28cfb274ef75d560a60b46305fe610", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g4b344745e387-r1"}),
  core("cap32", "4.2.3", "cap32-wasm.data", 1029996, "534321cbb8f3f62fd2d2c8cc01b34ae50f6315869755218f8f6fa6581aa5083b", "2b1bc24a3fef304aca5a1e2a240b3ecde947fe4f72a3af75624953ccfc4e8faf", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g310cc579b79b-r4", defaultOptions: {keyboardInput: "enabled"}}),
  core("crocods", "4.2.3", "crocods-wasm.data", 976148, "8c70df810436f225c5a2b40f31555636d6e12eacd41968f28b7dc708a9c6db10", "51e5f77fbcd99f13c49efae470290e4d1215ad10bc992e4a3332da72568119c9", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gbe00fb904da0-r1", defaultOptions: {keyboardInput: "enabled"}}),
  core("desmume", "4.2.3", "desmume-wasm.data", 1163097, "a5cfdf6ec1ea99d94ca28a7d29763ef8de99f0b54a95b5e41823458d08e7c966", "75718204377a8996d0e36fcdb0c410312782c87076492df0c3cbd79a12adbce8", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gc6317a446c31-r1", inputMode: "POINTER"}),
  core("desmume2015", "4.2.3", "desmume2015-wasm.data", 1036047, "131a83cc45ade519b48956d5d4628df2561ad99c5272524a1f141d44f43fa2e1", "8938820986310fa2011103bea8068f3f6d68e4a89cf21c00dc581398368362e2", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gb4ae0af744cf-r1", inputMode: "POINTER"}),
  core("dosbox_pure", "4.2.3", "dosbox_pure-thread-wasm.data", 1811506, "ad4368ae51924e23f8a36a2c8fd3dc36d04bd3c1e249e5f4fae782ee78527025", "d7343fb6a79bf35c939f34194dc33ff85d46f198de5a5efe2446cc2ce12048d5", {contentKinds: ["DOS_BUNDLE"]}),
  core("fbalpha2012_cps1", "4.2.3", "fbalpha2012_cps1-wasm.data", 1031240, "15b47667eb3c3746649c79e997b9f8c463f83bed9f61f51322cbe4db3d6e078e", "8e95c25731ad4868449f5bb6f8b238c8fa6ea2352e117817b124764354465da9"),
  core("fbalpha2012_cps2", "4.2.3", "fbalpha2012_cps2-wasm.data", 982195, "b73afff3f7265900f1d5ba7b1ece3982b1931467bcb87187b53058201cb56561", "49337524b4f659313286e136114730ce5b96342b272cd71259dd984a06fa6416", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g3fb5b89d2ab7-r1"}),
  core("fbalpha", "4.2.3", "fbalpha-wasm.data", 4458494, "18ea6e0b352f757323602b856514a4955d99766c4c0a72df7eb2e457120373a4", "498ac8f941f1a46643e160fec07949e94a010c7335a1cf186f459bcfbdf71a86", {artifactFlavor: "OVERRIDE", coreBundleVersion: "0.2.97.44"}),
  core("fbneo", "4.2.3", "fbneo-wasm.data", 9266434, "a7e443ce455e6ca4d68c59edf1680a0ce9c5dfd4a61ae50932b419cca0374194", "cebc4e094c59a75120f6b3703756068e3761567fa2d1b0f10a718ac7262bd265"),
  core("fceumm", "4.2.3", "fceumm-wasm.data", 1054015, "8c449fd5c36646fb0769423ed6ffa9efbdfc21fbfdc9bac7952b559d34d5b493", "d1a20a10b27908b6f199ed8d10f7ccf4376065b8a733492aee53b4d4a2c2f26d"),
  core("freeintv", "4.2.3", "freeintv-wasm.data", 1139022, "e5f84b6a322e5b01b077e6e60895f52555af6ddc5838bfc775f946a0d44a8d6e", "9a5045b039305fbc0ed13a679cb6534980f2b2b4e1cb321ba9d109c5cc0c9062"),
  core("fuse", "4.2.3", "fuse-wasm.data", 1218229, "791fe40dfba9ac236c5c14d629d555133c5fe3c36d1dbdc2a48ced487da51373", "0f2dee6ecd4bd57fe793239ec42bd6efa4b4b8696aae4f62a2a469cad2a22f32", {defaultOptions: {keyboardInput: "enabled"}}),
  core("gambatte", "4.2.3", "gambatte-wasm.data", 967156, "ad67c7bf57f8f8b62606048e6ea498afac5b5abc76ad8de5f9dfc2a6719374bb", "c1d7561f109647715f8795c8fa977318dc78bfc847cd8879bb029d62c55fa605"),
  core("gearboy", "4.2.3", "gearboy-wasm.data", 939366, "d129ca8dc45365915d8f4443d34f4c341acab48adc190237ebafb752cca6fb5b", "5eb6524df57da9107933ac20ad80021c050a4926f9a9070ad25e072a7d4ae2fc", {artifactFlavor: "OVERRIDE", defaultOptions: {gearboy_sgb: "Enabled", gearboy_sgb_border: "Enabled"}}),
  core("lutro", "4.2.3", "lutro-wasm.data", 997735, "78a74af63f9ef4a576ccff17f7e6c8c2f62a2cbf833a2ccb0d6d298653bca5bd", "72abaf1fabdd6fbfe562c14c860ad2f6b4af796734df61afbbd6c3a8d418c4dc", {artifactFlavor: "OVERRIDE"}),
  core("daphne", "4.2.3", "daphne-thread-wasm.data", 1220109, "cc4d1c4b4fbdd8c8a5b3c6e9800a466886fbe62268118a54cc8fa78361edcf1c", "4b568ecd9f0d156559940c72117ebc670ad2678f81c0be23c3bd3abbb7c4eb29", {artifactFlavor: "THREAD_WASM", contentKinds: ["DAPHNE_PROJECT"]}),
  core("gearcoleco", "4.2.3", "gearcoleco-wasm.data", 891907, "164e213e4d5f2c14a0f2b55da973ed5a54ef7601cb352e64c9a73ace1a7ba606", "1c377b55d252fc7133bb99b845c1bc1931a3f9989fd1410659c50bd3b2a78a4d"),
  genesisPlusGX,
  {...genesisPlusGX, targetId: "genesis_plus_gx_cd", defaultOptions: {...genesisPlusGX.defaultOptions, genesis_plus_gx_cd_precache: "disabled"}},
  core("genesis_plus_gx_wide", "4.2.3", "genesis_plus_gx_wide-wasm.data", 1007775, "653b59f5b4c3147c6786313ecd60c6657b1bc0d465814919d363728afa93b2e0", "76fc52778209b88d6e7c22aa921d735c9bb8dbf53fea08e74ec08ce3c26b6d60"),
  core("handy", "4.2.3", "handy-wasm.data", 862304, "ab49f61338fcc3b79a945b02005815066c4d9aadb8de6ab59c408dc158aaeeff", "7fdd80119886994285f34905a38b7159d6c807539d0533bbd786ec442023a810"),
  core("mame2003", "4.2.3", "mame2003-wasm.data", 5029085, "55101c1e658b06b07c14734165e1f1d991cb7ca82087ad36985118f5e6473993", "e0111a90ea0a03615b5017f246156bc84d522f4697ee147bafa758f07e87b001", {artifactFlavor: "OVERRIDE", canvasResizePolicy: "ON_GAME_START_TO_CSS_PIXELS", coreBundleVersion: "retrom-core-gb6c6d52d8d63-r1"}),
  core("mame2003_plus", "4.2.3", "mame2003_plus-wasm.data", 5417111, "26e6f5bf72b7225a67ff0c0798d603cc3adf57a5c9463aeb8b8197f6673fef26", "7a54c1af75784bce49c021972018300dde6ccb26ad23e26fc5d251f1250cda2f", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g09e84fe55799-r1"}),
  core("mednafen_ngp", "4.2.3", "mednafen_ngp-wasm.data", 871904, "cdfe377bd380e418507dccda50d8664eecb06ebe1d2e5fbf5f397be859d1c83d", "9705cd898514bb807cfad0db67473e6f1e2db98152da802dad024a3d7243f0c5"),
  core("mednafen_pce", "4.2.3", "mednafen_pce-wasm.data", 1030586, "d9a80c18c1a4930308920085119047c43005cc3b8725266767be0861c11bb719", "4e38c4b57b292472414f17f7d4068794bac0e36bca092c583213a7240a7db2fc", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-ga178f2f002b3-r1", defaultOptions: {pce_cdimagecache: "disabled"}}),
  core("mednafen_pcfx", "4.2.3", "mednafen_pcfx-wasm.data", 967561, "185e098b05db8250dd0a20735f2bbef18130faec7905f758b8c61b74d84140c4", "8ac8f026f1ff6d0625e7e679aed4de637040d0d3f7fc7ae25ae77e0a758223e7", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gb5170235dd6c-r1", defaultOptions: {pcfx_cdimagecache: "disabled"}}),
  core("mednafen_psx_hw", "4.2.3", "mednafen_psx_hw-wasm.data", 1216520, "a080ee3a906ab842beb78e3c1d3eedba27c02226727073f5c13d3fd05d7dc6f1", "fce1af580bd0164ff5c43c422e59295ecd5b07f9aaa629a0e740ddbe15103447", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g779b8942761a-r1", defaultOptions: {beetle_psx_hw_renderer: "software"}}),
  core("mednafen_wswan", "4.2.3", "mednafen_wswan-wasm.data", 879301, "234397276e4a8ff01485e0135ea8e89e78e60fc156120e41bd0a4dd3b4c71626", "9464c4678de89cf1f9a22e8b6d46fc1b9c39b942e8cac7a637562b49799c12ea"),
  core("melonds", "4.2.3", "melonds-wasm.data", 1194723, "f3ad9e42bb3ccd5c9bece23445b56e2d10d2cae8cc33a2c0591529d0a83cdfeb", "a49a496144b36878d44947a042a229a31b91aa59bda98c8b5e9e3f38cbe2a9c2", {inputMode: "POINTER"}),
  core("mgba", "4.2.3", "mgba-wasm.data", 1055616, "01fcaf6d4296ef1db6676e0c69400c4474e24572d0b2b99cc097e4ae885e02d7", "e21839353146c163d01400509dd77ef0fa03b6d8a77ffe93f0a6a424a971dac5"),
  core("mupen64plus_next", "4.2.3", "mupen64plus_next-wasm.data", 1451795, "2da1cbce9fda395e3ae83ca5787353baa159142d45ef3ea90f108b92524f76cc", "1471de394753ecff65b8945f8656c3187c8c2ba1119ac432e4b2a65e20167a07"),
  core("nestopia", "4.2.3", "nestopia-wasm.data", 1219547, "051de1b67a5b582b8a1bac6b99471d4f9f883ce3b3603d00330c1a066e546375", "513140634c8fe76611e0231be5a782805ce3217be17da39941bbac64b075a229"),
  core("opera", "4.2.3", "opera-wasm.data", 869511, "c904eb51534cac02e4c1d8cf09a14c6c884acab6a949ff5d00277b4a8488ca56", "c09a224185446e5751744bb6fa4230f95dcb558f1f6716684f9db3c41e52fd43", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-ge96e6292659b-r1", defaultOptions: {opera_nvram_storage: "per game"}}),
  core("parallel_n64", "4.2.3", "parallel_n64-wasm.data", 1039770, "6cf2e3eecdf91429bbf4d2b29718d1158fe6a4251bfa11263a1e05c786ad07c8", "75bdcd74b1c3739444717c17096c9f0cf9fec50ac2cbdd85100bade701c1c43f", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g56f4daf8ec9b-r1"}),
  core("pcsx_rearmed", "4.2.3", "pcsx_rearmed-wasm.data", 1044717, "921f46b700164b2269c4d764469a6cc75ca594e1915aec96d771d5ca95e8e9c1", "61168e8711ef5e03f68036e740ea533a4139c164abca22060a76bb53cb49203e", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g588e1338f85a-r1"}),
  core("picodrive", "4.2.3", "picodrive-wasm.data", 1034483, "bb5d50b8b88111b583977d2f7a16d01a822b3deda9205048d99ecaad2c56d861", "043ab4ae01f3018243aaf1dce6d5eb1ce098c146154be8f8a50914a4e42edfb0"),
  core("ppsspp", "4.2.3", "ppsspp-thread-wasm.data", 4548468, "b75f51aa9c66bfb20c3b056b0dc5f9246516648786d0f0e73d636f224ff9080f", "d3c58abe2b9a375044ea03ceca1cfd4bb035507e8c7eff5c52401a21c3bc130d", {outputSizeLimit: {width: 960, height: 544}, startupActions: [press(2000, 0), press(5000, 0)]}),
  core("prboom", "4.2.3", "prboom-wasm.data", 1091036, "830686c3b5176de25de45846f8cad9153803478718e6a487dda938437ecd0c0e", "5468d3146d11438aed17c6e7b93357912cf7638a6352edd9386ef4c2c4b8b38c"),
  core("prosystem", "4.2.3", "prosystem-wasm.data", 852864, "d3483e1c155c8d26e6b7b299c8ecc58c5abcfa0c5af5f03b75a55d219e71c3c8", "5ab7fa94d4cc9da68fff24911d76a32d3fba8ffbecd3fec740a1992670df809e"),
  core("puae", "4.2.3", "puae-thread-wasm.data", 4181827, "ed1af40b8fbf9551fb5363231100bdeefbdb38bcf27ad851384996ecf7aa8f24", "e150a3fa66c27e6075f7edf4a9925936e282d7906393f20d16fc2c1aa3f0ade0", {coreBundleVersion: "retrom-core-g2245d3443cc1-r4", inputMode: "POINTER"}),
  core("quasi88", "4.2.3", "quasi88-wasm.data", 1041569, "c23c7f390bc5a8071a13e3c9e860c1ab96f34792bd531ca79ee12cff6a67c57d", "e3f7752189bac0b364e2fc4daf6a3a69176ccddf87c0177a30b7bc99d1621e8a", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g459bbc6e90ca-r1", defaultOptions: {keyboardInput: "enabled", q88_basic_mode: "N88 V2"}}),
  core("same_cdi", "4.2.3", "same_cdi-wasm.data", 3415820, "1d07b71fff367395acb9cd7a8c2695efeafef88bbba6945c05ef4eeaca736bf9", "8acc59c454742f01f2b6c7eeb68fbc9cfda0241d77666a6540d66d0d0f8cb177", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-gcfb05d803f54-r2"}),
  core("smsplus", "4.2.3", "smsplus-wasm.data", 855876, "0f197c5e0000f17b2d072122a72b3f8fc1693514c4014fcd9694eec78584aa08", "a09612f1d088bffe8d9c107caf196b023710ed4aaeaa24f05caee7eec8591ff0"),
  core("snes9x", "4.2.3", "snes9x-wasm.data", 1093765, "eaa0bcfce67673809886e50387a80a616b719502175db64c090d04c9d75958ee", "f2ecf64d84dc3845ccd9828daf48436667f6aa79e6a5d6c41f0965f0151f1f34"),
  core("stella2014", "4.2.3", "stella2014-wasm.data", 1051659, "6c96c6b1746f3f05ca599066abe131a36c77ca61fc20a9e2a7560540457c487d", "f5244febaf876003e9acf97e09b8785f1f51563c3f96527232652c1d9ec40e68"),
  core("vecx", "4.2.3", "vecx-wasm.data", 856452, "3880ffff1aa380551eb21f4ff0b39392abf0fbe3897cba02e7ae8330ce23aa1f", "84de64676bb28b4dcc39869b75543e7d6020824718058ca55403389e307895d8", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g8f671cc9d737-r2"}),
  core("vice_x128", "4.2.3", "vice_x128-wasm.data", 1595414, "dbac85e530b006c2d17e200c445de582c7ea272bacf333e4b4f8c1e391ed8506", "e8ef53ec0bc53244319e87a8f6b75396f077a982dd4438743a52e82f0c136126", {inputMode: "POINTER"}),
  core("vice_x64", "4.2.3", "vice_x64-wasm.data", 1528680, "ccc5a868163b67e21f6f4c4cc994a6290cf44ab079eaf28e3a992defa2bd66f0", "643787490d9f261abe7a329d6d2daac8b2cdf469f037adcdac0fa8262fb37d50", {inputMode: "POINTER"}),
  core("vice_x64sc", "4.2.3", "vice_x64sc-wasm.data", 1523457, "77f58884c81b58721cbc4754ffc5574838219258e9390630c352a494a3f335ab", "4b788799ef1225e48610b99bdf746425ba6e2bda27fa105fd1238dfbb9fb47cb", {inputMode: "POINTER"}),
  core("vice_xpet", "4.2.3", "vice_xpet-wasm.data", 1372018, "abc999e5603d327d0ee8329bab6209edb6aa02bfd8296d5913ec54f8ee1d052d", "dfa2fa5e3e6b6183bcda9bbfb1c1469f41ac88b7d08c9a0c885e3f878bef35dd", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g1b4309f4d56d-r2", defaultOptions: {keyboardInput: "enabled", vice_pet_model: "4032", vice_userport_joytype: "PET"}}),
  core("vice_xplus4", "4.2.3", "vice_xplus4-wasm.data", 1416694, "5725e2b32b7c7bf7fd49cf7fc117eae20ca96a67676a8642147b2ebf130750fb", "230a0b53aa7889dc4746bcb2c8f2b1a28b51c50c9a911d623b52d0426310c3bb", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g1b4309f4d56d-r2", defaultOptions: {keyboardInput: "enabled", vice_joyport: "1"}}),
  core("vice_xvic", "4.2.3", "vice_xvic-wasm.data", 1400563, "8d77779568ff9ac2fe46f11ad6f37e39cc6be44dae337e0fb8cda4f29f283a49", "dc63426f1804edb9ca95a8417c68ec792c0ef52ec860ff1c0e99717415aeb8d9", {artifactFlavor: "OVERRIDE"}),
  core("virtualjaguar", "4.2.3", "virtualjaguar-wasm.data", 1199923, "16b62c38e6921fb5b410ab507ba6bc77edcaccbba532ae4711b9521a4256ba6d", "b9443f7fc635a091b9460773bb0261bd5c4a9b5cb5ed3162286553e173e6c742", {artifactFlavor: "OVERRIDE"}),
  core("yabause", "4.2.3", "yabause-wasm.data", 984832, "83813b6627184250ece4628737952212cf437c45966f989d1f98333b50db8a21", "f2cdde5acad790bb7685933d8f38a739025faa2d6eaee02e1f94a48f9dcf850b", {artifactFlavor: "OVERRIDE", coreBundleVersion: "retrom-core-g7b612a6b63dc-r1", contentKinds: ["SINGLE_FILE"]}),
] as const;

function hostKeyboardShortcuts(): ("PAUSE" | "MENU")[] {
  return ["MENU"];
}

const targets = cores.map((entry) => {
  const targetId = entry.targetId ?? entry.id;
  return defineTarget({
  coreAssetPaths: [entry.asset],
  adapterId: entry.id === "gam4980" ? "emulatorjs-gam4980" : entry.id === "lavaxemu" ? "emulatorjs-lavaxemu" : entry.id === "bsnes" ? "emulatorjs-bsnes" : entry.id === "flycast" ? "emulatorjs-flycast" : entry.id === "ppsspp" ? "emulatorjs-psp" : entry.id === "lutro" ? "emulatorjs-lutro" : entry.id === "daphne" ? "emulatorjs-daphne" : `emulatorjs-${entry.release}`,
  assetPaths: [
    ...commonAssets(entry.release),
    ...emulatorRequirementAssets(targetId),
    entry.asset,
    ...(entry.id === "daphne" ? [`assets/${entry.release}/data/cores/daphne-resources.zip`] : []),
    ...(entry.id === "ppsspp" ? [`assets/${entry.release}/data/cores/ppsspp-assets.zip`, `assets/${entry.release}/data/compression/extractzip.js`] : []),
    `assets/${entry.release}/data/cores/reports/${entry.id}.json`,
  ].sort(compareUtf8),
  checkpointMaxBytes: entry.id === "lutro" ? 16 * 1024 * 1024 : 256 * 1024 * 1024,
  displayName: displayName(targetId),
  frameMode: "SAME_ORIGIN_BLANK",
  id: providerTargetId(targetId),
  implementation: {
    artifactFlavor: entry.artifactFlavor,
    artifactSetSha256: entry.artifactSetSha256,
    canvasResizePolicy: entry.canvasResizePolicy,
    outputSizeLimit: entry.outputSizeLimit,
    contentKinds: entry.contentKinds,
    coreAssetPath: entry.asset,
    coreBundleVersion: entry.coreBundleVersion,
    coreSha256: entry.sha256,
    coreSizeBytes: entry.sizeBytes,
    defaultOptions: entry.defaultOptions,
    biosOptions: firmwareOptions(entry.id),
    inputMode: entry.inputMode,
    release: entry.release,
    runtimeCore: entry.id,
    contentAcceptance: ["azahar", "fbneo", "fbalpha", "flycast"].includes(entry.id) ? "CORE_RESULT_V1" as const : "START_EVENT" as const,
    startupActions: entry.startupActions,
  },
  inputs: targetInputs(entry, targetId),
  contentIO: emulatorContentPolicies(targetId),
  ...targetFetchPolicy(targetId),
  ...(emulatorContentRequirements(targetId) ? {contentRequirements: emulatorContentRequirements(targetId)} : {}),
  ...(emulatorArcadeDAT(targetId) ? {arcadeDAT: emulatorArcadeDAT(targetId)} : {}),
  ...romSetDeclaration(targetId),
  contentMembers: emulatorContentMembers(entry.id),
  inputFilter: true,
  hostKeyboardShortcuts: hostKeyboardShortcuts(),
  nativeSettings: !["daphne", "dosbox_pure"].includes(entry.id),
  targetOptionsSchema: targetOptionsSchema(entry.id),
  requiresThreads: entry.requiresThreads,
  videoModes: ["daphne", "dosbox_pure"].includes(entry.id) ? ["original", "pixel"] :
    ["adaptive-sharpen", "original", "pixel", "sharp-bilinear", "smooth"],
  });
});

export const emulatorJsProviderDefinition = defineProvider({
  adapters: storageAdapters(adapters),
  providerApiVersion: 1,
  providerId: "emulatorjs",
  providerVersion,
  targets,
});

export type EmulatorImplementation = (typeof targets)[number]["implementation"];

function romSetDeclaration(targetId: string) {
  const romSetSelection = emulatorROMSetSelection(targetId);
  return romSetSelection ? {romSetSelection} : {};
}

function targetInputs(entry: CoreSource, targetId: string) {
  if (["daphne", "dosbox_pure"].includes(entry.id)) {
    return inputs.map(input => input.role === "game" ? {...input, kind: "FILE_TREE" as const} : input);
  }
  if (["neocd", "genesis_plus_gx_cd", "flycast", "fbneo", "supermodel"].includes(targetId) ||
    entry.id === "flycast" || emulatorDiscRangeCores.has(targetId)) {
    return inputs.map(input => input.role === "game" ? {...input, kind: "SEEKABLE_BLOB" as const} : input);
  }
  return inputs;
}

function targetFetchPolicy(targetId: string) {
  if (targetId === "supermodel") {return {fetchPolicy: supermodelZipFetchPolicy};}
  if (targetId === "fbneo") {return {fetchPolicy: arcadeZipFetchPolicy};}
  if (["neocd", "genesis_plus_gx_cd", "daphne", "dosbox_pure",
    "flycast", "flycast-atomiswave", "flycast-naomi", "flycast-naomi2"].includes(targetId)) {
    return {fetchPolicy: discRangeFetchPolicy};
  }
  return emulatorDiscRangeCores.has(targetId) ? {fetchPolicy: discRangeFetchPolicy} : {};
}

function core(
  id: string,
  release: RuntimeRelease,
  filename: string,
  sizeBytes: number,
  sha256: string,
  artifactSetSha256: string,
  overrides: Partial<Omit<CoreSource, "id" | "release" | "asset" | "sizeBytes" | "sha256" | "artifactSetSha256">> = {},
): CoreSource {
  const thread = filename.includes("-thread-wasm.data");
  const candidate = typeof __RETROM_PFB_CORE_INPUTS__ === "undefined" ? undefined : __RETROM_PFB_CORE_INPUTS__[id];
  return {
    artifactFlavor: thread ? "THREAD_WASM" : "WASM",
    artifactSetSha256,
    asset: `assets/${release}/data/cores/${filename}`,
    canvasResizePolicy: "NONE",
    outputSizeLimit: null,
    contentKinds: ["SINGLE_FILE"],
    coreBundleVersion: release,
    id,
    inputMode: "STANDARD",
    release,
    requiresThreads: thread,
    sha256,
    sizeBytes,
    startupActions: [],
    ...overrides,
    ...(candidate ? {
      sha256: candidate.sha256,
      sizeBytes: candidate.sizeBytes,
      artifactSetSha256: candidate.artifactSetSha256,
      coreBundleVersion: `pfb-${candidate.artifactSetSha256}`,
      ...(candidate.asset ? {asset: candidate.asset} : {}),
      ...(candidate.requiresThreads !== undefined ? {requiresThreads: candidate.requiresThreads} : {}),
      ...(candidate.artifactFlavor ? {artifactFlavor: candidate.artifactFlavor} : {}),
    } : {}),
    defaultOptions: {webgl2Enabled: "enabled", ...overrides.defaultOptions},
  };
}

function press(delayMs: number, control: number): StartupAction {
  return {control, delayMs, durationMs: 120, event: "GAME_START", kind: "PRESS_CONTROL", player: 0};
}

function commonAssets(release: RuntimeRelease) {
  const paths = [
    "data/loader.js", "data/emulator.min.js", "data/emulator.min.css", "data/emulator.css",
    "data/src/emulator.js", "data/src/nipplejs.js", "data/src/shaders.js", "data/src/storage.js",
    "data/src/gamepad.js", "data/src/GameManager.js", "data/src/socket.io.min.js", "data/src/compression.js",
    "data/compression/extract7z.js", "data/compression/extractzip.js", "data/localization/en-US.json",
    "data/localization/zh-CN.json", "data/localization/retroarch.json", "data/cores/cores.json",
  ];
  return paths.map((path) => `assets/${release}/${path}`);
}

function displayName(value: string) {
  if (value === "flycast-atomiswave") {return "Flycast Atomiswave";}
  if (value === "flycast-naomi") {return "Flycast NAOMI";}
  if (value === "flycast-naomi2") {return "Flycast NAOMI 2";}
  if (value === "fbalpha") {return "FBAlpha 0.2.97.44";}
  if (value === "bsnes") {return value;}
  if (value === "o2em") {return "O2EM";}
  if (value === "lavaxemu") {return "LavaXEmu";}
  return value.split("_").map((part) => part.length <= 3 ? part.toUpperCase() :
    `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`).join(" ");
}

function firmwareOptions(coreId: string): Readonly<Record<string, string>> {
  const options: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    gambatte: {gambatte_gb_bootloader: "enabled"}, mgba: {mgba_use_bios: "ON"}, flycast: {reicast_hle_bios: "disabled"},
  };
  return options[coreId] ?? {};
}
function providerTargetId(runtimeCore: string) {return runtimeCore.replaceAll("_", "-");}

function compareUtf8(left: string, right: string) {
  const encoder = new TextEncoder();
  const leftBytes = encoder.encode(left);
  const rightBytes = encoder.encode(right);
  const sharedLength = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = leftBytes[index] - rightBytes[index];
    if (difference !== 0) return difference;
  }
  return leftBytes.length - rightBytes.length;
}

function emulatorContentMembers(core: string): NonNullable<import("../../provider/declarations.js").TargetDeclaration["contentMembers"]> {
  return core === "daphne" ? {game: {support: eagerPolicy(contentLimits.firmwareFile)}} : {};
}

function targetOptionsSchema(coreId: string): TargetOptionsSchema {
  return coreId === "theodore" ? thomsonOptionsSchema : emulatorJsOptionsSchema;
}
