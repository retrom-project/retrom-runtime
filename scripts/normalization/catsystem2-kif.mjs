import {createHash} from "node:crypto";
import {createWriteStream} from "node:fs";
import {mkdir, rm} from "node:fs/promises";
import {dirname} from "node:path";
import {requireLocator, safePath} from "../runtime-archive-input.mjs";
import {readLocatorRange} from "./artemis-pfs.mjs";
import {EXTRACT_CHUNK_BYTES, HEADER_PROBE_BYTES, hasLegacyVideoHeader, utf8Compare} from "./media-transcode.mjs";
import {makeMoleboxBlowfish} from "./molebox-codec.mjs";

const sjisDecoder = new TextDecoder("shift_jis");
const utf16leDecoder = new TextDecoder("utf-16le");
const VIDEO_EXT_RE = /\.(wmv|avi|mpg|mpeg|ogv)$/iu;
const KIF_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const KIF_ALPHABET_CODES = Uint8Array.from(KIF_ALPHABET, ch => ch.charCodeAt(0));
const KIF_KEY_ENTRY = "__key__.dat";
const MAX_KIF_ENTRIES = 100000;
const MAX_PE_SECTION_BYTES = 32 * 1024 * 1024;

// Standard Blowfish initial Pi P18 + S4x256 constants (public domain, Schneier 1993).
const BLOWFISH_PI_HEX =
  "243f6a8885a308d313198a2e03707344a4093822299f31d0082efa98ec4e6c89" +
  "452821e638d01377be5466cf34e90c6cc0ac29b7c97c50dd3f84d5b5b5470917" +
  "9216d5d98979fb1bd1310ba698dfb5ac2ffd72dbd01adfb7b8e1afed6a267e96" +
  "ba7c9045f12c7f9924a19947b3916cf70801f2e2858efc16636920d871574e69" +
  "a458fea3f4933d7e0d95748f728eb658718bcd5882154aee7b54a41dc25a59b5" +
  "9c30d5392af26013c5d1b023286085f0ca417918b8db38ef8e79dcb0603a180e" +
  "6c9e0e8bb01e8a3ed71577c1bd314b2778af2fda55605c60e65525f3aa55ab94" +
  "5748986263e8144055ca396a2aab10b6b4cc5c341141e8cea15486af7c72e993" +
  "b3ee1411636fbc2a2ba9c55d741831f6ce5c3e169b87931eafd6ba336c24cf5c" +
  "7a325381289586773b8f48986b4bb9afc4bfe81b6628219361d809ccfb21a991" +
  "487cac605dec8032ef845d5de98575b1dc262302eb651b8823893e81d396acc5" +
  "0f6d6ff383f442392e0b4482a484200469c8f04a9e1f9b5e21c66842f6e96c9a" +
  "670c9c61abd388f06a51a0d2d8542f68960fa728ab5133a36eef0b6c137a3be4" +
  "ba3bf0507efb2a98a1f1651d39af017666ca593e82430e888cee8619456f9fb4" +
  "7d84a5c33b8b5ebee06f75d885c12073401a449f56c16aa64ed3aa62363f7706" +
  "1bfedf72429b023d37d0d724d00a1248db0fead349f1c09b075372c980991b7b" +
  "25d479d8f6e8def7e3fe501ab6794c3b976ce0bd04c006bac1a94fb6409f60c4" +
  "5e5c9ec2196a246368fb6faf3e6c53b51339b2eb3b52ec6f6dfc511f9b30952c" +
  "cc814544af5ebd09bee3d004de334afd660f2807192e4bb3c0cba85745c8740f" +
  "d20b5f39b9d3fbdb5579c0bd1a60320ad6a100c6402c7279679f25fefb1fa3cc" +
  "8ea5e9f8db3222f83c7516dffd616b152f501ec8ad0552ab323db5fafd238760" +
  "53317b483e00df829e5c57bbca6f8ca01a87562edf1769dbd542a8f6287effc3" +
  "ac6732c68c4f5573695b27b0bbca58c8e1ffa35db8f011a010fa3d98fd2183b8" +
  "4afcb56c2dd1d35b9a53e479b6f84565d28e49bc4bfb9790e1ddf2daa4cb7e33" +
  "62fb1341cee4c6e8ef20cada36774c01d07e9efe2bf11fb495dbda4dae909198" +
  "eaad8e716b93d5a0d08ed1d0afc725e08e3c5b2f8e7594b78ff6e2fbf2122b64" +
  "8888b812900df01c4fad5ea0688fc31cd1cff191b3a8c1ad2f2f2218be0e1777" +
  "ea752dfe8b021fa1e5a0cc0fb56f74e818acf3d6ce89e299b4a84fe0fd13e0b7" +
  "7cc43b81d2ada8d9165fa2668095770593cc7314211a1477e6ad206577b5fa86" +
  "c75442f5fb9d35cfebcdaf0c7b3e89a0d6411bd3ae1e7e4900250e2d2071b35e" +
  "226800bb57b8e0af2464369bf009b91e5563911d59dfa6aa78c14389d95a537f" +
  "207d5ba202e5b9c5832603766295cfa911c819684e734a41b3472dca7b14a94a" +
  "1b5100529a532915d60f573fbc9bc6e42b60a47681e6740008ba6fb5571be91f" +
  "f296ec6b2a0dd915b6636521e7b9f9b6ff34052ec585566453b02d5da99f8fa1" +
  "08ba47996e85076a4b7a70e9b5b32944db75092ec4192623ad6ea6b049a7df7d" +
  "9cee60b88fedb266ecaa8c71699a17ff5664526cc2b19ee1193602a575094c29" +
  "a0591340e4183a3e3f54989a5b429d656b8fe4d699f73fd6a1d29c07efe830f5" +
  "4d2d38e6f0255dc14cdd20868470eb266382e9c6021ecc5e09686b3f3ebaefc9" +
  "3c9718146b6a70a1687f358452a0e286b79c5305aa5007373e07841c7fdeae5c" +
  "8e7d44ec5716f2b8b03ada37f0500c0df01c1f040200b3ffae0cf51a3cb574b2" +
  "25837a58dc0921bdd19113f97ca92ff69432477322f547013ae5e58137c2dadc" +
  "c8b576349af3dda7a94461460fd0030eecc8c73ea4751e41e238cd993bea0e2f" +
  "3280bba1183eb3314e548b384f6db9086f420d03f60a04bf2cb8129024977c79" +
  "5679b072bcaf89afde9a771fd9930810b38bae12dccf3f2e5512721f2e6b7124" +
  "501adde69f84cd877a5847187408da17bc9f9abce94b7d8cec7aec3adb851dfa" +
  "63094366c464c3d2ef1c18473215d908dd433b3724c2ba1612a14d432a65c451" +
  "50940002133ae4dd71dff89e10314e5581ac77d65f11199b043556f1d7a3c76b" +
  "3c11183b5924a509f28fe6ed97f1fbfa9ebabf2c1e153c6e86e34570eae96fb1" +
  "860e5e0a5a3e2ab3771fe71c4e3d06fa2965dcb999e71d0f803e89d65266c825" +
  "2e4cc9789c10b36ac6150eba94e2ea78a5fc3c531e0a2df4f2f74ea7361d2b3d" +
  "1939260f19c279605223a708f71312b6ebadfe6eeac31f66e3bc4595a67bc883" +
  "b17f37d1018cff28c332ddefbe6c5aa56558218568ab9802eecea50fdb2f953b" +
  "2aef7dad5b6e2f841521b62829076170ecdd4775619f151013cca830eb61bd96" +
  "0334fe1eaa0363cfb5735c904c70a239d59e9e0bcbaade14eecc86bc60622ca7" +
  "9cab5cabb2f3846e648b1eaf19bdf0caa02369b9655abb5040685a323c2ab4b3" +
  "319ee9d5c021b8f79b540b19875fa09995f7997e623d7da8f837889a97e32d77" +
  "11ed935f166812810e358829c7e61fd696dedfa17858ba9957f584a51b227263" +
  "9b83c3ff1ac24696cdb30aeb532e30548fd948e46dbc312858ebf2ef34c6ffea" +
  "fe28ed61ee7c3c735d4a14d9e864b7e342105d14203e13e045eee2b6a3aaabea" +
  "db6c4f15facb4fd0c742f442ef6abbb5654f3b1d41cd2105d81e799e86854dc7" +
  "e44b476a3d816250cf62a1f25b8d2646fc8883a0c1c7b6a37f1524c369cb7492" +
  "47848a0b5692b285095bbf00ad19489d1462b17423820e0058428d2a0c55f5ea" +
  "1dadf43e233f70613372f0928d937e41d65fecf16c223bdb7cde3759cbee7460" +
  "4085f2a7ce77326ea607808419f8509ee8efd85561d99735a969a7aac50c06c2" +
  "5a04abfc800bcadc9e447a2ec3453484fdd567050e1e9ec9db73dbd3105588cd" +
  "675fda79e3674340c5c43465713e38d83d28f89ef16dff20153e21e78fb03d4a" +
  "e6e39f2bdb83adf7e93d5a68948140f7f64c261c94692934411520f77602d4f7" +
  "bcf46b2ed4a20068d40824713320f46a43b7d4b7500061af1e39f62e97244546" +
  "14214f74bf8b88404d95fc1d96b591af70f4ddd366a02f45bfbc09ec03bd9785" +
  "7fac6dd031cb850496eb27b355fd3941da2547e6abca0a9a28507825530429f4" +
  "0a2c86dae9b66dfb68dc1462d7486900680ec0a427a18dee4f3ffea2e887ad8c" +
  "b58ce0067af4d6b6aace1e7cd3375fecce78a399406b2a4220fe9e35d9f385b9" +
  "ee39d7ab3b124e8b1dc9faf74b6d185626a36631eae397b23a6efa74dd5b4332" +
  "6841e7f7ca7820fbfb0af54ed8feb397454056acba48952755533a3a20838d87" +
  "fe6ba9b7d096954b55a867bca1159a58cca9296399e1db33a62a4a563f3125f9" +
  "5ef47e1c9029317cfdf8e80204272f7080bb155c05282ce395c11548e4c66d22" +
  "48c1133fc70f86dc07f9c9ee41041f0f404779a45d886e17325f51ebd59bc0d1" +
  "f2bcc18f41113564257b7834602a9c60dff8e8a31f636c1b0e12b4c202e1329e" +
  "af664fd1cad181156b2395e0333e92e13b240b62eebeb92285b2a20ee6ba0d99" +
  "de720c8c2da2f728d012784595b794fd647d0862e7ccf5f05449a36f877d48fa" +
  "c39dfd27f33e8d1e0a476341992eff743a6f6eabf4f8fd37a812dc60a1ebddf8" +
  "991be14cdb6e6b0dc67b55106d672c372765d43bdcd0e804f1290dc7cc00ffa3" +
  "b5390f92690fed0b667b9ffbcedb7d9ca091cf0bd9155ea3bb132f88515bad24" +
  "7b9479bf763bd6eb37392eb3cc1159798026e297f42e312d6842ada7c66a2b3b" +
  "12754ccc782ef11c6a124237b79251e706a1bbe64bfb63501a6b101811caedfa" +
  "3d25bdd8e2e1c3c9444216590a121386d90cec6ed5abea2a64af674eda86a85f" +
  "bebfe98864e4c3fe9dbc8057f0f7c08660787bf86003604dd1fd8346f6381fb0" +
  "7745ae04d736fccc83426b33f01eab71b08041873c005e5f77a057bebde8ae24" +
  "55464299bf582e614e58f48ff2ddfda2f474ef388789bdc25366f9c3c8b38e74" +
  "b475f25546fcd9b97aeb26618b1ddf84846a0e79915f95e2466e598e20b45770" +
  "8cd55591c902de4cb90bace1bb8205d011a862487574a99eb77f19b6e0a9dc09" +
  "662d09a1c4324633e85a1f0209f0be8c4a99a0251d6efe101ab93d1d0ba5a4df" +
  "a186f20f2868f169dcb7da83573906fea1e2ce9b4fcd7f5250115e01a70683fa" +
  "a002b5c40de6d0279af88c27773f8641c3604c0661a806b5f0177a28c0f586e0" +
  "006058aa30dc7d6211e69ed72338ea6353c2dd94c2c21634bbcbee5690bcb6de" +
  "ebfc7da1ce591d766f05e4094b7c018839720a3d7c927c2486e3725f724d9db9" +
  "1ac15bb4d39eb8fced54557808fca5b5d83d7cd34dad0fc41e50ef5eb161e6f8" +
  "a28514d96c51133c6fd5c7e756e14ec4362abfceddc6c837d79a323492638212" +
  "670efa8e406000e03a39ce37d3faf5cfabc277375ac52d1b5cb0679e4fa33742" +
  "d382274099bc9bbed5118e9dbf0f7315d62d1c7ec700c47bb78c1b6b21a19045" +
  "b26eb1be6a366eb45748ab2fbc946e79c6a376d26549c2c8530ff8ee468dde7d" +
  "d5730a1d4cd04dc62939bbdba9ba4650ac9526e8be5ee304a1fad5f06a2d519a" +
  "63ef8ce29a86ee22c089c2b843242ef6a51e03aa9cf2d0a483c061ba9be96a4d" +
  "8fe51550ba645bd62826a2f9a73a3ae14ba99586ef5562e9c72fefd3f752f7da" +
  "3f046f6977fa0a5980e4a91587b086019b09e6ad3b3ee593e990fd5a9e34d797" +
  "2cf0b7d9022b8b5196d5ac3a017da67dd1cf3ed67c7d2d281f9f25cfadf2b89b" +
  "5ad6b4725a88f54ce029ac71e019a5e647b0acfded93fa9be8d3c48d283b57cc" +
  "f8d5662979132e28785f0191ed756055f7960e44e3d35e8c15056dd488f46dba" +
  "03a161250564f0bdc3eb9e153c9057a297271aeca93a072a1b3f6d9b1e6321f5" +
  "f59c66fb26dcf3197533d928b155fdf5035634828aba3cbb28517711c20ad9f8" +
  "abcc5167ccad925f4de817513830dc8e379d58629320f991ea7a90c2fb3e7bce" +
  "5121ce64774fbe32a8b6e37ec3293d4648de53696413e680a2ae0810dd6db224" +
  "69852dfd09072166b39a460a6445c0dd586cdecf1c20c8ae5bbef7dd1b588d40" +
  "ccd2017f6bb4e3bbdda26a7e3a59ff453e350a44bcb4cdd572eacea8fa6484bb" +
  "8d6612aebf3c6f47d29be463542f5d9eaec2771bf64e6370740e0d8de75b1357" +
  "f8721671af537d5d4040cb084eb4e2cc34d2466a0115af84e1b0042895983a1d" +
  "06b89fb4ce6ea0486f3f3b823520ab82011a1d4b277227f8611560b1e7933fdc" +
  "bb3a792b344525bda08839e151ce794b2f32c9b7a01fbac9e01cc87ebcc7d1f6" +
  "cf0111c3a1e8aac71a908749d44fbd9ad0dadecbd50ada380339c32ac6913667" +
  "8df9317ce0b12b4ff79e59b743f5bb3af2d519ff27d9459cbf97222c15e6fc2a" +
  "0f91fc719b941525fae59361ceb69cebc2a8645912baa8d1b6c1075ee3056a0c" +
  "10d25065cb03a442e0ec6e0e1698db3b4c98a0be3278e9649f1f9532e0d392df" +
  "d3a0342b8971f21e1b0a74414ba3348cc5be7120c37632d8df359f8d9b992f2e" +
  "e60b6f470fe3f11de54cda541edad891ce6279cfcd3e7e6f1618b166fd2c1d05" +
  "848fd2c5f6fb2299f523f357a632762393a8353156cccd02acf081625a75ebb5" +
  "6e16369788d273ccde96629281b949d04c50901b71c65614e6c6c7bd327a140a" +
  "45e1d006c3f27b9ac9aa53fd62a80f00bb25bfe235bdd2f671126905b2040222" +
  "b6cbcf7ccd769c2b53113ec01640e3d338abbd602547adf0ba38209cf746ce76" +
  "77afa1c52075606085cbfe4e8ae88dd87aaaf9b04cf9aa7e1948c25c02fb8a8c" +
  "01c36ae4d6ebe1f990d4f869a65cdea03f09252dc208e69fb74e6132ce77e25b" +
  "578fdfe33ac372e6";

const BLOWFISH_P_BYTES = Buffer.alloc(72);
const BLOWFISH_S_BYTES = Buffer.alloc(4096);
for (let i = 0; i < 18; i++) {
  BLOWFISH_P_BYTES.writeUInt32LE(Number.parseInt(BLOWFISH_PI_HEX.slice(i * 8, i * 8 + 8), 16) >>> 0, i * 4);
}
for (let i = 0; i < 1024; i++) {
  const at = (18 + i) * 8;
  BLOWFISH_S_BYTES.writeUInt32LE(Number.parseInt(BLOWFISH_PI_HEX.slice(at, at + 8), 16) >>> 0, i * 4);
}

let KIF_LCG794_A = 1;
let KIF_LCG794_C = 0;
for (let i = 0; i < 794; i++) {
  KIF_LCG794_A = Math.imul(KIF_LCG794_A, 69069) >>> 0;
  KIF_LCG794_C = (Math.imul(KIF_LCG794_C, 69069) + 1) >>> 0;
}

export function makeCatSystem2Blowfish(keyBytes) {
  if (!keyBytes || keyBytes.length === 0 || keyBytes.length > 511) {return null;}
  const decrypt = makeMoleboxBlowfish(BLOWFISH_P_BYTES, BLOWFISH_S_BYTES, Buffer.from(keyBytes), 511);
  return bytes => decrypt(bytes, false);
}

export function kifHash(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x80000000 ? 0x04c11db7 : 0)) >>> 0;
    }
    crc = ~crc >>> 0;
  }
  return crc >>> 0;
}

export function kifFirstUint32(seed) {
  const n0 = seed >>> 0;
  const n1 = (Math.imul(69069, n0) + 1) >>> 0;
  const mt0 = ((n0 & 0xffff0000) | (n1 >>> 16)) >>> 0;
  const n2 = (Math.imul(69069, n1) + 1) >>> 0;
  const n3 = (Math.imul(69069, n2) + 1) >>> 0;
  const mt1 = ((n2 & 0xffff0000) | (n3 >>> 16)) >>> 0;
  const n794 = (Math.imul(KIF_LCG794_A, n0) + KIF_LCG794_C) >>> 0;
  const n795 = (Math.imul(69069, n794) + 1) >>> 0;
  const mt397 = ((n794 & 0xffff0000) | (n795 >>> 16)) >>> 0;
  const y = ((mt0 & 0x80000000) | (mt1 & 0x7fffffff)) >>> 0;
  let r = (mt397 ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0;
  r ^= r >>> 11;
  r ^= (r << 7) & 0x9d2c5680;
  r ^= (r << 15) & 0xefc60000;
  return (r ^ (r >>> 18)) >>> 0;
}

export function decryptKifFilename(raw, v2Hash, index) {
  const k = kifFirstUint32((v2Hash + index) >>> 0);
  const baseShift = ((k >>> 24) + ((k >>> 16) & 0xff) + ((k >>> 8) & 0xff) + (k & 0xff)) & 0xff;
  const out = Buffer.allocUnsafe(raw.length);
  let len = 0;
  for (let j = 0; j < raw.length && raw[j] !== 0; j++) {
    const c = raw[j];
    const p = c >= 0x61 && c <= 0x7a ? c - 0x61 : c >= 0x41 && c <= 0x5a ? c - 0x41 + 26 : -1;
    out[len++] = p >= 0
      ? KIF_ALPHABET_CODES[(((51 - ((baseShift + j) % 52) - p) % 52) + 52) % 52]
      : c;
  }
  return sjisDecoder.decode(out.subarray(0, len));
}

function cString(bytes) {
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end < 0 ? bytes.length : end);
}

function isCleanVCodeToken(bytes) {
  return bytes.length > 0 && bytes.every(b =>
    (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x2d || b === 0x5f,
  );
}

function findPeResource(bytes, type, name) {
  if (bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {return null;}
  const pe = bytes.readUInt32LE(0x3c);
  if (pe + 24 > bytes.length || bytes.subarray(pe, pe + 4).toString("latin1") !== "PE\0\0") {return null;}
  const optional = pe + 24;
  if (optional + 2 > bytes.length) {return null;}
  const magic = bytes.readUInt16LE(optional);
  const directory = optional + (magic === 0x10b ? 96 : magic === 0x20b ? 112 : 0);
  if (directory === optional || directory + 24 > bytes.length) {return null;}
  const rva = bytes.readUInt32LE(directory + 16);
  const size = bytes.readUInt32LE(directory + 20);
  if (!rva || !size) {return null;}
  const sectionCount = bytes.readUInt16LE(pe + 6);
  const optSize = bytes.readUInt16LE(pe + 20);
  const sectionTable = optional + optSize;
  if (sectionTable + sectionCount * 40 > bytes.length) {return null;}
  const sections = [];
  for (let i = 0; i < sectionCount; i++) {
    const at = sectionTable + i * 40;
    sections.push({
      rva: bytes.readUInt32LE(at + 12),
      size: bytes.readUInt32LE(at + 16),
      offset: bytes.readUInt32LE(at + 20),
    });
  }
  const map = (address, length) => {
    const sec = sections.find(s => address >= s.rva && address + length <= s.rva + s.size);
    if (!sec) {return -1;}
    const at = sec.offset + address - sec.rva;
    return at >= 0 && at + length <= bytes.length ? at : -1;
  };
  const base = map(rva, size);
  if (base < 0) {return null;}
  const range = (at, length) => (at >= 0 && at + length <= size ? base + at : -1);
  const identifier = value => {
    if (!(value & 0x80000000)) {return value;}
    const at = range(value & 0x7fffffff, 2);
    if (at < 0) {return null;}
    const length = bytes.readUInt16LE(at);
    const strAt = range(at - base + 2, length * 2);
    if (strAt < 0) {return null;}
    return utf16leDecoder.decode(bytes.subarray(strAt, strAt + length * 2));
  };
  let offset = 0;
  for (const key of [type, name]) {
    const at = range(offset, 16);
    if (at < 0) {return null;}
    const count = bytes.readUInt16LE(at + 12) + bytes.readUInt16LE(at + 14);
    if (range(offset + 16, count * 8) < 0) {return null;}
    let target = null;
    for (let i = 0; i < count; i++) {
      const entry = at + 16 + i * 8;
      if (identifier(bytes.readUInt32LE(entry)) === key) {
        target = bytes.readUInt32LE(entry + 4);
        break;
      }
    }
    if (target === null || !(target & 0x80000000)) {return null;}
    offset = target & 0x7fffffff;
  }
  const at = range(offset, 16);
  if (at < 0) {return null;}
  const count = bytes.readUInt16LE(at + 12) + bytes.readUInt16LE(at + 14);
  if (range(offset + 16, count * 8) < 0) {return null;}
  const languages = new Map();
  for (let i = 0; i < count; i++) {
    const entry = at + 16 + i * 8;
    const id = bytes.readUInt32LE(entry);
    const target = bytes.readUInt32LE(entry + 4);
    if (target & 0x80000000) {return null;}
    const data = range(target, 16);
    if (data < 0) {return null;}
    const address = bytes.readUInt32LE(data);
    const length = bytes.readUInt32LE(data + 4);
    const rawAt = map(address, length);
    if (rawAt < 0) {return null;}
    languages.set(id, bytes.subarray(rawAt, rawAt + length));
  }
  for (const candidate of [0, 0x411, 0x11, 0x409]) {
    if (languages.has(candidate)) {return languages.get(candidate);}
  }
  return languages.values().next().value ?? null;
}

function extractCompiledDefaultStartupKey(bytes) {
  if (bytes.length < 256 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {return null;}
  const pe = bytes.readUInt32LE(0x3c);
  if (pe + 24 > bytes.length || bytes.subarray(pe, pe + 4).toString("latin1") !== "PE\0\0") {return null;}
  const optional = pe + 24;
  if (optional + 32 > bytes.length || bytes.readUInt16LE(optional) !== 0x10b || bytes.readUInt16LE(pe + 20) < 96) {return null;}
  const imageBase = bytes.readUInt32LE(optional + 28);
  const sectionCount = bytes.readUInt16LE(pe + 6);
  const optSize = bytes.readUInt16LE(pe + 20);
  const sections = [];
  for (let i = 0; i < sectionCount; i++) {
    const at = optional + optSize + i * 40;
    if (at + 40 > bytes.length) {break;}
    const virtualSize = bytes.readUInt32LE(at + 8);
    const rva = bytes.readUInt32LE(at + 12);
    const rawSize = bytes.readUInt32LE(at + 16);
    const rawOffset = bytes.readUInt32LE(at + 20);
    const characteristics = bytes.readUInt32LE(at + 36);
    if (rawOffset + rawSize > bytes.length) {continue;}
    sections.push({
      va: imageBase + rva,
      size: Math.max(virtualSize, rawSize),
      rawOffset,
      rawSize,
      executable: (characteristics & 0x20000000) !== 0,
    });
  }
  const vaFromRaw = raw => {
    const sec = sections.find(s => raw >= s.rawOffset && raw < s.rawOffset + s.rawSize);
    return sec ? sec.va + (raw - sec.rawOffset) : -1;
  };
  const rawFromVA = va => {
    const sec = sections.find(s => va >= s.va && va < s.va + s.size);
    return sec && va - sec.va < sec.rawSize ? sec.rawOffset + (va - sec.va) : -1;
  };
  const readAsciiCStringAtVA = (va, maxLength = 64) => {
    const raw = rawFromVA(va);
    if (raw < 0) {return null;}
    const limit = Math.min(bytes.length, raw + maxLength + 1);
    let end = raw;
    while (end < limit && bytes[end] !== 0) {
      if (bytes[end] < 0x20 || bytes[end] > 0x7e) {return null;}
      end++;
    }
    if (end === raw || end >= limit || bytes[end] !== 0) {return null;}
    return bytes.subarray(raw, end);
  };
  const needle = Buffer.from("V_CODE\0", "ascii");
  const vcodeVAs = [];
  for (let idx = bytes.indexOf(needle); idx >= 0; idx = bytes.indexOf(needle, idx + 1)) {
    const va = vaFromRaw(idx);
    if (va > 0) {vcodeVAs.push(va);}
  }
  if (!vcodeVAs.length) {return null;}
  for (const sec of sections) {
    if (!sec.executable) {continue;}
    const start = sec.rawOffset;
    const end = sec.rawOffset + sec.rawSize;
    for (const vcodeVA of vcodeVAs) {
      const b0 = vcodeVA & 0xff, b1 = (vcodeVA >>> 8) & 0xff, b2 = (vcodeVA >>> 16) & 0xff, b3 = (vcodeVA >>> 24) & 0xff;
      for (let at = start + 8; at + 10 <= end; at++) {
        if (bytes[at] !== 0x68 || bytes[at + 1] !== b0 || bytes[at + 2] !== b1 || bytes[at + 3] !== b2 || bytes[at + 4] !== b3) {continue;}
        let hasDataPush = false;
        for (let probe = at + 5; probe + 5 <= Math.min(end, at + 16); probe++) {
          if (bytes[probe] !== 0x68) {continue;}
          const text = readAsciiCStringAtVA(bytes.readUInt32LE(probe + 1), 8);
          if (text && text.toString("ascii") === "DATA") {hasDataPush = true; break;}
        }
        if (!hasDataPush) {continue;}
        const windowStart = Math.max(start, at - 40);
        for (let callAt = at - 5; callAt >= windowStart + 7; callAt--) {
          if (bytes[callAt] !== 0xe8) {continue;}
          for (let keyPush = callAt - 5; keyPush >= Math.max(windowStart + 2, callAt - 20); keyPush--) {
            if (bytes[keyPush] !== 0x68) {continue;}
            const candidate = readAsciiCStringAtVA(bytes.readUInt32LE(keyPush + 1), 64);
            if (!candidate) {continue;}
            const len = candidate.length;
            if ((keyPush >= windowStart + 2 && bytes[keyPush - 2] === 0x6a && bytes[keyPush - 1] === len) ||
                (keyPush >= windowStart + 5 && bytes[keyPush - 5] === 0x68 && bytes.readUInt32LE(keyPush - 4) === len)) {
              return Buffer.from(candidate);
            }
          }
        }
      }
    }
  }
  return null;
}

export function readCatSystem2VCode2FromBytes(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const input = findPeResource(buf, "V_CODE2", "DATA") ?? findPeResource(buf, "V_CODE", "DATA");
  if (!input || input.length === 0) {return null;}
  const keyRes = findPeResource(buf, "KEY_CODE", "KEY");
  let key = null;
  if (keyRes) {
    if (keyRes.length === 512) {return null;}
    if (keyRes.length > 0 && keyRes.length < 512) {
      const decoded = Buffer.allocUnsafe(keyRes.length);
      for (let i = 0; i < keyRes.length; i++) {decoded[i] = keyRes[i] ^ 0xcd;}
      key = cString(decoded);
      if (!key.length) {return null;}
    } else {
      key = Buffer.from("open_cs2", "ascii");
    }
  } else {
    key = extractCompiledDefaultStartupKey(buf) ?? Buffer.from("open_cs2", "ascii");
  }
  const decrypt = makeCatSystem2Blowfish(key);
  if (!decrypt) {return null;}
  const aligned = input.length & ~7;
  if (aligned === 0) {return null;}
  const out = Buffer.concat([decrypt(input.subarray(0, aligned)), Buffer.alloc(8)]);
  const code = cString(out);
  return code.length ? Uint8Array.from(code) : null;
}

export async function readCatSystem2VCode2FromLocator(locator, signal) {
  signal?.throwIfAborted();
  if (locator.sizeBytes < 64) {return null;}
  const headerProbe = await readLocatorRange(locator, 0, Math.min(4096, locator.sizeBytes));
  if (headerProbe[0] !== 0x4d || headerProbe[1] !== 0x5a) {return null;}
  const pe = headerProbe.readUInt32LE(0x3c);
  if (pe > 65536 || pe + 24 > locator.sizeBytes) {return null;}
  const peHead = pe + 24 <= headerProbe.length
    ? headerProbe
    : await readLocatorRange(locator, 0, Math.min(pe + 4096, locator.sizeBytes));
  if (peHead.subarray(pe, pe + 4).toString("latin1") !== "PE\0\0") {return null;}
  const sectionCount = peHead.readUInt16LE(pe + 6);
  const optSize = peHead.readUInt16LE(pe + 20);
  const tableEnd = pe + 24 + optSize + sectionCount * 40;
  if (tableEnd > locator.sizeBytes || sectionCount > 128) {return null;}
  const fullHeader = tableEnd <= peHead.length ? peHead : await readLocatorRange(locator, 0, tableEnd);
  let maxSectionEnd = tableEnd;
  for (let i = 0; i < sectionCount; i++) {
    const at = pe + 24 + optSize + i * 40;
    const rawSize = fullHeader.readUInt32LE(at + 16);
    const rawOffset = fullHeader.readUInt32LE(at + 20);
    if (rawOffset + rawSize <= locator.sizeBytes && rawOffset + rawSize > maxSectionEnd) {
      maxSectionEnd = rawOffset + rawSize;
    }
  }
  const readSize = Math.min(locator.sizeBytes, maxSectionEnd);
  if (readSize > MAX_PE_SECTION_BYTES) {return null;}
  const image = await readLocatorRange(locator, 0, readSize);
  return readCatSystem2VCode2FromBytes(image);
}

function isKifKeyEntry(table, offset, nameBytes) {
  const slice = table.subarray(offset, offset + nameBytes);
  const end = slice.indexOf(0);
  const len = end < 0 ? slice.length : end;
  if (len !== KIF_KEY_ENTRY.length) {return false;}
  return slice.subarray(0, len).toString("latin1") === KIF_KEY_ENTRY;
}

function hasNonZeroAfterNul(rawName) {
  const nul = rawName.indexOf(0);
  if (nul < 0) {return false;}
  for (let i = nul + 1; i < rawName.length; i++) {
    if (rawName[i] !== 0) {return true;}
  }
  return false;
}

export async function openKifArchive(locator, size, getVCode2, signal) {
  signal?.throwIfAborted();
  if (size < 8) {return null;}
  const header = await readLocatorRange(locator, 0, 8);
  if (header.subarray(0, 4).toString("latin1") !== "KIF\0") {return null;}
  const count = header.readUInt32LE(4);
  if (count === 0 || count > MAX_KIF_ENTRIES) {return null;}
  const fits72 = 8 + count * 72 <= size;
  const fits40 = 8 + count * 40 <= size;
  if (!fits72 && !fits40) {return null;}
  const tableBytes = await readLocatorRange(locator, 8, fits72 ? count * 72 : count * 40);

  const openWithStride = async stride => {
    const nameBytes = stride - 8;
    const minOffset = 8 + count * stride;
    if (minOffset > size || count * stride > tableBytes.length) {return null;}
    let keyIndex = -1;
    for (let i = 0; i < count; i++) {
      if (!isKifKeyEntry(tableBytes, i * stride, nameBytes)) {continue;}
      if (keyIndex >= 0) {return null;}
      keyIndex = i;
    }
    if (keyIndex >= 0) {
      const codeBytes = await getVCode2();
      if (!codeBytes?.length) {return {missingKey: true};}
      const v2Hash = kifHash(codeBytes);
      const seed = tableBytes.readUInt32LE(keyIndex * stride + nameBytes + 4);
      const fileKey = kifFirstUint32(seed);
      const keyBytes = Buffer.alloc(4);
      keyBytes.writeUInt32LE(fileKey, 0);
      const decryptBlock = makeCatSystem2Blowfish(keyBytes);
      if (!decryptBlock) {return null;}
      const entries = [];
      const pair = Buffer.alloc(8);
      for (let i = 0; i < count; i++) {
        if (i === keyIndex) {continue;}
        const at = i * stride;
        pair.writeUInt32LE((tableBytes.readUInt32LE(at + nameBytes) + i) >>> 0, 0);
        pair.writeUInt32LE(tableBytes.readUInt32LE(at + nameBytes + 4), 4);
        const plain = decryptBlock(pair);
        const offset = plain.readUInt32LE(0);
        const entrySize = plain.readUInt32LE(4);
        if (offset < minOffset || entrySize > size - offset) {return null;}
        entries.push({
          name: decryptKifFilename(tableBytes.subarray(at, at + nameBytes), v2Hash, i),
          offset,
          size: entrySize,
        });
      }
      const cleanNames = !hasNonZeroAfterNul(tableBytes.subarray(keyIndex * stride, keyIndex * stride + nameBytes));
      return {encrypted: true, decryptBlock, entries, cleanNames};
    }
    const entries = [];
    let cleanNames = true;
    for (let i = 0; i < count; i++) {
      const at = i * stride;
      const offset = tableBytes.readUInt32LE(at + nameBytes);
      const entrySize = tableBytes.readUInt32LE(at + nameBytes + 4);
      if (offset < minOffset || entrySize > size - offset) {return null;}
      const rawName = tableBytes.subarray(at, at + nameBytes);
      if (rawName[0] === 0) {return null;}
      if (cleanNames && hasNonZeroAfterNul(rawName)) {cleanNames = false;}
      const nul = rawName.indexOf(0);
      const name = sjisDecoder.decode(nul < 0 ? rawName : rawName.subarray(0, nul));
      entries.push({name, offset, size: entrySize});
    }
    return {encrypted: false, decryptBlock: null, entries, cleanNames};
  };

  const toResult = res => ({encrypted: res.encrypted, decryptBlock: res.decryptBlock, entries: res.entries});
  if (!fits72) {
    const res = await openWithStride(40);
    return res && !res.missingKey ? toResult(res) : null;
  }
  const primary = await openWithStride(72);
  if (primary?.missingKey) {return null;}
  if (primary && primary.cleanNames) {return toResult(primary);}
  const fallback = await openWithStride(40);
  if (fallback && !fallback.missingKey && (!primary || fallback.cleanNames)) {
    return toResult(fallback);
  }
  return primary ? toResult(primary) : null;
}

export async function readKifEntryHead(locator, entry, decryptBlock, maxBytes = HEADER_PROBE_BYTES) {
  const take = Math.min(entry.size, maxBytes);
  if (take <= 0) {return Buffer.alloc(0);}
  if (!decryptBlock) {
    return readLocatorRange(locator, entry.offset, take);
  }
  const encryptedEnd = entry.size & ~7;
  const encStop = Math.min((take + 7) & ~7, encryptedEnd);
  const rawLen = Math.max(take, encStop);
  const raw = await readLocatorRange(locator, entry.offset, rawLen);
  if (encStop === 0) {return raw.subarray(0, take);}
  const plainPrefix = decryptBlock(raw.subarray(0, encStop));
  if (rawLen === encStop) {return plainPrefix.subarray(0, take);}
  return Buffer.concat([plainPrefix, raw.subarray(encStop)]).subarray(0, take);
}

export async function extractKifEntryToFile(locator, entry, decryptBlock, destPath, signal) {
  await mkdir(dirname(destPath), {recursive: true});
  const writer = createWriteStream(destPath, {flags: "wx", mode: 0o600});
  const hasher = createHash("sha256");
  try {
    let pos = 0;
    while (pos < entry.size) {
      signal?.throwIfAborted();
      const take = Math.min(EXTRACT_CHUNK_BYTES, entry.size - pos);
      const raw = await readLocatorRange(locator, entry.offset + pos, take);
      if (raw.length !== take) {throw new Error("RUNTIME_CONTENT_CHANGED");}
      let chunk = raw;
      if (decryptBlock) {
        const encLen = raw.length & ~7;
        if (encLen === raw.length) {
          chunk = decryptBlock(raw);
        } else if (encLen > 0) {
          chunk = Buffer.concat([decryptBlock(raw.subarray(0, encLen)), raw.subarray(encLen)]);
        }
      }
      hasher.update(chunk);
      if (!writer.write(chunk)) {
        await new Promise((resolve, reject) => {
          writer.once("drain", resolve);
          writer.once("error", reject);
        });
      }
      pos += chunk.length;
    }
    await new Promise((resolve, reject) => writer.end(err => err ? reject(err) : resolve()));
    return {sizeBytes: pos, sha256: hasher.digest("hex")};
  } catch (err) {
    writer.destroy();
    await rm(destPath, {force: true});
    throw err;
  }
}

function normalizeResourcePath(name) {
  if (typeof name !== "string" || name.includes("\0")) {return null;}
  const normalized = name.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-z]:/iu.test(normalized)) {return null;}
  const parts = normalized.split("/").filter(part => part && part !== ".");
  if (!parts.length || parts.includes("..")) {return null;}
  const joined = parts.join("/").toLowerCase();
  return safePath(joined) ? joined : null;
}

// Mirror catsystem2-web's GameFiles.resolveGameRootEntries for split-root layouts (e.g. setup/movie.int).
function rebaseSplitRootEntries(entries) {
  const hasRootCore = entries.some(({rel}) => {
    const norm = rel.replace(/^patch\//iu, "");
    return norm === "main.kcs" || norm === "kcs/main.kcs" || /^(?:config|kcs|scene)\.int$/iu.test(norm);
  });
  if (hasRootCore) {return entries;}
  const hasRootStartup = entries.some(({rel}) => {
    const norm = rel.replace(/^patch\//iu, "");
    return norm === "startup.xml" || norm === "config/startup.xml" || norm === "startup.ini" || norm === "config/startup.ini";
  });
  const startupDirs = new Set();
  const archiveDirs = new Set();
  const coreArchiveDirs = new Set();
  for (const {rel} of entries) {
    if (/^(?:patch|backup)\//iu.test(rel)) {continue;}
    const startupMatch = /^(.+)\/config\/startup\.(?:xml|ini)$/iu.exec(rel) ?? /^(.+)\/startup\.(?:xml|ini)$/iu.exec(rel);
    if (startupMatch && !/(?:^|\/)(?:patch|backup)$/iu.test(startupMatch[1])) {startupDirs.add(startupMatch[1]);}
    const archiveMatch = /^(.+)\/[^/]+\.int$/iu.exec(rel) ?? /^(.+)\/kcs\/main\.kcs$/iu.exec(rel) ?? /^(.+)\/main\.kcs$/iu.exec(rel);
    if (archiveMatch && !/(?:^|\/)(?:patch|backup)$/iu.test(archiveMatch[1])) {archiveDirs.add(archiveMatch[1]);}
    const coreMatch = /^(.+)\/(?:config|kcs|scene)\.int$/iu.exec(rel) ?? /^(.+)\/kcs\/main\.kcs$/iu.exec(rel) ?? /^(.+)\/main\.kcs$/iu.exec(rel);
    if (coreMatch && !/(?:^|\/)(?:patch|backup)$/iu.test(coreMatch[1])) {coreArchiveDirs.add(coreMatch[1]);}
  }
  const candidates = [...startupDirs].filter(dir => (hasRootStartup ? coreArchiveDirs : archiveDirs).has(dir));
  if (!candidates.length) {return entries;}
  const minDepth = Math.min(...candidates.map(dir => dir.split("/").length));
  const shallowest = candidates.filter(dir => dir.split("/").length === minDepth);
  if (shallowest.length !== 1) {return entries;}
  const prefix = `${shallowest[0]}/`;
  const preserved = new Set();
  const rebased = [];
  if (hasRootStartup) {
    for (const item of entries) {
      if (item.rel.startsWith(prefix)) {continue;}
      preserved.add(item.rel);
      rebased.push(item);
    }
  }
  for (const item of entries) {
    if (!item.rel.startsWith(prefix)) {continue;}
    const target = item.rel.slice(prefix.length);
    if (hasRootStartup && preserved.has(target)) {continue;}
    rebased.push({...item, rel: target});
  }
  return rebased.length ? rebased : entries;
}

function parseStartupIntMounts(xmlBytes) {
  const xml = sjisDecoder.decode(xmlBytes);
  const mounts = [];
  const blockRe = /<int\d+\b[^>]*>([\s\S]*?)<\/int\d+>/giu;
  for (const match of xml.matchAll(blockRe)) {
    const body = match[1];
    const name = /<name\b[^>]*>([^<]+)<\/name>/iu.exec(body)?.[1]?.trim().toLowerCase() ?? "";
    const archive = /<int\b[^>]*>([^<]+)<\/int>/iu.exec(body)?.[1]?.trim() ?? "";
    const ext = /<ext\b[^>]*>([^<]+)<\/ext>/iu.exec(body)?.[1]?.trim().toLowerCase().replace(/^\./u, "") ?? "";
    const directory = /<dir\b[^>]*>([^<]+)<\/dir>/iu.exec(body)?.[1]?.trim() ?? "";
    const normArchive = normalizeResourcePath(archive);
    const normDir = normalizeResourcePath(directory);
    if (normArchive || normDir) {mounts.push({name, archive: normArchive, ext, directory: normDir});}
  }
  return mounts;
}

function parseStartupIniIntMounts(iniBytes) {
  const text = sjisDecoder.decode(iniBytes);
  const slots = new Map();
  let inInt = false;
  for (const rawLine of text.split(/\r\n|\r|\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";") || line.startsWith("//")) {continue;}
    const section = /^\[([^\]]+)\]$/u.exec(line);
    if (section) {
      inInt = section[1].trim().toLowerCase() === "int";
      continue;
    }
    if (!inInt) {continue;}
    const eq = line.indexOf("=");
    if (eq <= 0) {continue;}
    const match = /^(int|ext|dir|name)(\d+)$/iu.exec(line.slice(0, eq).trim());
    if (!match) {continue;}
    const idx = Number(match[2]);
    const slot = slots.get(idx) ?? {};
    slot[match[1].toLowerCase()] = line.slice(eq + 1).trim();
    slots.set(idx, slot);
  }
  const mounts = [];
  for (const idx of [...slots.keys()].sort((a, b) => a - b)) {
    const slot = slots.get(idx);
    const normArchive = normalizeResourcePath(slot.int ?? "");
    const normDir = normalizeResourcePath(slot.dir ?? "");
    if (!normArchive && !normDir) {continue;}
    const ext = (slot.ext ?? "").trim().toLowerCase().replace(/^\./u, "");
    const derivedName = normArchive
      ? normArchive.split("/").at(-1).replace(/\.int$/iu, "")
      : normDir.split("/").at(-1);
    const name = (slot.name ?? "").trim().toLowerCase() || derivedName;
    mounts.push({name, archive: normArchive, ext, directory: normDir});
  }
  return mounts;
}

async function parseListMounts(context, entries) {
  const rows = [];
  for (const item of entries) {
    if (!/\.lst$/iu.test(item.rel) || item.file.sizeBytes === 0 || item.file.sizeBytes > 1024 * 1024) {continue;}
    const raw = await readLocatorRange(requireLocator(context, item.file), 0, item.file.sizeBytes);
    const text = sjisDecoder.decode(raw);
    for (const line of text.split(/\r\n|\r|\n/u)) {
      const source = line.replace(/\/\/.*$/u, "").replaceAll("\"", "").trim();
      if (!source) {continue;}
      const slash = source.indexOf("/");
      const directory = slash < 0 ? source : source.slice(0, slash);
      const archive = slash < 0 ? "" : source.slice(slash + 1);
      const normDir = directory ? normalizeResourcePath(directory) : "";
      const normArch = archive ? normalizeResourcePath(archive) : "";
      rows.push({list: item.rel, loosePrefix: normDir ? `${normDir}/` : "", archivePrefix: normArch ? `${normArch}/` : ""});
    }
  }
  return rows;
}

function addAlias(target, candidate) {
  const norm = normalizeResourcePath(candidate);
  if (norm) {target.add(norm);}
}

function applyListAliases(sources, listRows, isLoose) {
  const snapshot = [...sources];
  for (const row of listRows) {
    if (isLoose && row.loosePrefix) {
      for (const name of snapshot) {
        if (name.startsWith(row.loosePrefix)) {
          addAlias(sources, `${row.list}/${name.slice(row.loosePrefix.length)}`);
        }
      }
    }
    if (row.archivePrefix) {
      for (const name of snapshot) {
        if (name.startsWith(row.archivePrefix)) {
          addAlias(sources, `${row.list}/${name.slice(row.archivePrefix.length)}`);
        }
      }
    }
  }
}

function collectLayerEntries(files, projectRoot) {
  const base = [];
  const patchMap = new Map();
  const patchPrefix = `${projectRoot}.retrom/patches/`;
  for (const file of files) {
    if (!file.logicalKey.startsWith(projectRoot) || file.sizeBytes <= 0) {continue;}
    const relRaw = file.logicalKey.slice(projectRoot.length);
    if (/\.fwp$/iu.test(relRaw)) {continue;}
    if (relRaw.startsWith(".retrom/")) {
      if (!file.logicalKey.startsWith(patchPrefix)) {continue;}
      const rest = file.logicalKey.slice(patchPrefix.length);
      const slash = rest.indexOf("/");
      if (slash <= 0) {continue;}
      const patchId = rest.slice(0, slash);
      const patchRel = normalizeResourcePath(rest.slice(slash + 1));
      if (!patchRel || /(?:^|\/)backup\//iu.test(patchRel)) {continue;}
      const list = patchMap.get(patchId) ?? [];
      list.push({file, rel: patchRel});
      patchMap.set(patchId, list);
      continue;
    }
    const norm = normalizeResourcePath(relRaw);
    if (!norm || /(?:^|\/)backup\//iu.test(norm)) {continue;}
    base.push({file, rel: norm});
  }
  const rebasedBase = rebaseSplitRootEntries(base).sort((a, b) => utf8Compare(a.file.logicalKey, b.file.logicalKey));
  const layers = [rebasedBase];
  for (const patchId of [...patchMap.keys()].sort(utf8Compare)) {
    layers.push(patchMap.get(patchId).sort((a, b) => utf8Compare(a.file.logicalKey, b.file.logicalKey)));
  }
  return layers;
}

function compareExeOrder(a, b) {
  const isPatchA = /(?:^|\/)patch\//iu.test(a.rel);
  const isPatchB = /(?:^|\/)patch\//iu.test(b.rel);
  if (isPatchA !== isPatchB) {return Number(isPatchA) - Number(isPatchB);}
  const depthA = a.rel.split("/").length - 1;
  const depthB = b.rel.split("/").length - 1;
  if (depthA !== depthB) {return depthA - depthB;}
  return utf8Compare(a.rel, b.rel);
}

async function resolveFirstVCode2FromItems(context, exeItems) {
  let fallback = null;
  for (const item of exeItems) {
    try {
      const code = await readCatSystem2VCode2FromLocator(requireLocator(context, item.file), context.signal);
      if (!code?.length) {continue;}
      if (isCleanVCodeToken(code)) {return {clean: code, fallback: code};}
      fallback ??= code;
    } catch {
      // Helper or non-CatSystem2 executables do not supply V_CODE2.
    }
  }
  return {clean: null, fallback};
}

function makeLayerVCode2Resolvers(context, layers) {
  const cache = new Map();
  const resolveLayerOwn = layerIdx => {
    const key = `own:${layerIdx}`;
    let promise = cache.get(key);
    if (!promise) {
      const exeItems = layers[layerIdx].filter(item => /\.exe$/iu.test(item.rel)).sort(compareExeOrder);
      promise = resolveFirstVCode2FromItems(context, exeItems);
      cache.set(key, promise);
    }
    return promise;
  };
  const resolveBase = () => {
    let promise = cache.get("base");
    if (!promise) {
      promise = (async () => {
        const own = await resolveLayerOwn(0);
        if (own.clean) {return own.clean;}
        for (let i = 1; i < layers.length; i++) {
          const patch = await resolveLayerOwn(i);
          if (patch.clean) {return patch.clean;}
        }
        return own.fallback;
      })();
      cache.set("base", promise);
    }
    return promise;
  };
  return layerIdx => {
    if (layerIdx === 0) {return resolveBase;}
    return () => {
      const key = `layer:${layerIdx}`;
      let promise = cache.get(key);
      if (!promise) {
        promise = (async () => {
          const own = await resolveLayerOwn(layerIdx);
          if (own.clean) {return own.clean;}
          const base = await resolveBase();
          return base ?? own.fallback;
        })();
        cache.set(key, promise);
      }
      return promise;
    };
  };
}

async function collectStartupMountsByFormat(context, layer, getVCode2, filename, parseFn) {
  const mounts = [];
  const looseTargets = new Set([filename, `config/${filename}`, `patch/${filename}`, `patch/config/${filename}`]);
  for (const item of layer) {
    if (looseTargets.has(item.rel) && item.file.sizeBytes <= 1024 * 1024) {
      const bytes = await readLocatorRange(requireLocator(context, item.file), 0, item.file.sizeBytes);
      mounts.push(...parseFn(bytes));
    }
  }
  if (!mounts.length) {
    const configInts = layer.filter(item => /(?:^|\/)config\.int$/iu.test(item.rel));
    for (const configInt of configInts) {
      const loc = requireLocator(context, configInt.file);
      const kif = await openKifArchive(loc, configInt.file.sizeBytes, getVCode2, context.signal);
      const startupEntry = kif?.entries.find(entry => normalizeResourcePath(entry.name) === filename);
      if (startupEntry && startupEntry.size > 0 && startupEntry.size <= 1024 * 1024) {
        const bytes = await readKifEntryHead(loc, startupEntry, kif.decryptBlock, startupEntry.size);
        mounts.push(...parseFn(bytes));
      }
    }
  }
  return mounts;
}

async function collectStartupMounts(context, layer, getVCode2) {
  const xmlMounts = await collectStartupMountsByFormat(context, layer, getVCode2, "startup.xml", parseStartupIntMounts);
  if (xmlMounts.length) {return xmlMounts;}
  return collectStartupMountsByFormat(context, layer, getVCode2, "startup.ini", parseStartupIniIntMounts);
}

function addOverrideCategoryAliases(sources, entryRel, startupMounts, hasMovieInt) {
  const ext = entryRel.split(".").at(-1)?.toLowerCase() ?? "";
  let matchedMount = false;
  for (const mount of startupMounts) {
    if (mount.name !== "movie" && mount.name !== "veff" && (!mount.ext || mount.ext !== ext)) {continue;}
    matchedMount = true;
    if (mount.archive) {
      addAlias(sources, `${mount.archive}/${entryRel}`);
      addAlias(sources, `${mount.archive.replace(/\.int$/iu, "")}/${entryRel}`);
    }
    if (mount.directory) {
      addAlias(sources, `${mount.directory}/${entryRel}`);
    }
  }
  if (!matchedMount && hasMovieInt) {
    addAlias(sources, `movie.int/${entryRel}`);
    addAlias(sources, `movie/${entryRel}`);
  }
}

export async function scanCatSystem2Media(context, projectRoot) {
  const layers = collectLayerEntries(context.files, projectRoot);
  const vcode2ForLayer = makeLayerVCode2Resolvers(context, layers);
  const baseStartupMounts = await collectStartupMounts(context, layers[0], vcode2ForLayer(0));
  const baseListRows = await parseListMounts(context, layers[0]);
  const hasMovieInt = layers[0].some(item => /(?:^|\/)movie\.int$/iu.test(item.rel));

  const looseByDigest = new Map();
  const kifClips = [];

  for (let layerIdx = 0; layerIdx < layers.length; layerIdx++) {
    const layer = layers[layerIdx];
    const getVCode2 = vcode2ForLayer(layerIdx);
    const startupMounts = layerIdx === 0 ? baseStartupMounts : [...baseStartupMounts, ...await collectStartupMounts(context, layer, getVCode2)];
    const mountedArchives = new Set(startupMounts.map(mount => mount.archive).filter(Boolean));
    const listRows = layerIdx === 0 ? baseListRows : [...baseListRows, ...await parseListMounts(context, layer)];

    for (const item of layer) {
      context.signal?.throwIfAborted();
      const locator = requireLocator(context, item.file);
      if (/\.int$/iu.test(item.rel)) {
        const kif = await openKifArchive(locator, item.file.sizeBytes, getVCode2, context.signal);
        if (!kif) {continue;}
        const logicalArchive = item.rel.replace(/^patch\//iu, "");
        const archiveStem = logicalArchive.replace(/\.int$/iu, "");
        const isOverrideArchive = layerIdx > 0 || /^update[^/]*\.int$/iu.test(logicalArchive) || !mountedArchives.has(logicalArchive);
        for (const entry of kif.entries) {
          context.signal?.throwIfAborted();
          if (entry.size < 12 || /\.fwp$/iu.test(entry.name) || !VIDEO_EXT_RE.test(entry.name)) {continue;}
          const entryRel = normalizeResourcePath(entry.name);
          if (!entryRel) {continue;}
          const head = await readKifEntryHead(locator, entry, kif.decryptBlock, HEADER_PROBE_BYTES);
          if (!hasLegacyVideoHeader(head)) {continue;}
          const basename = entryRel.split("/").at(-1);
          const sources = new Set();
          addAlias(sources, `${logicalArchive}/${entryRel}`);
          addAlias(sources, `${archiveStem}/${entryRel}`);
          addAlias(sources, entryRel);
          addAlias(sources, basename);
          for (const mount of startupMounts) {
            if (mount.archive === logicalArchive && mount.directory) {
              addAlias(sources, `${mount.directory}/${entryRel}`);
            }
          }
          if (isOverrideArchive) {
            addOverrideCategoryAliases(sources, entryRel, startupMounts, hasMovieInt);
          }
          applyListAliases(sources, listRows, false);
          kifClips.push({
            kind: "kif",
            claimKeys: [item.file.logicalKey],
            sources: [...sources].sort(utf8Compare),
            size: entry.size,
            locator,
            entry,
            decryptBlock: kif.decryptBlock,
            identitySeed: `kif:${item.file.logicalKey}:${entry.offset}:${entry.size}:${entryRel}`,
          });
        }
        continue;
      }

      if (item.file.sizeBytes < 12 || !VIDEO_EXT_RE.test(item.rel)) {continue;}
      const head = await readLocatorRange(locator, 0, Math.min(HEADER_PROBE_BYTES, item.file.sizeBytes));
      if (!hasLegacyVideoHeader(head)) {continue;}
      const logicalPath = item.rel.replace(/^patch\//iu, "");
      const basename = logicalPath.split("/").at(-1);
      const sources = new Set();
      addAlias(sources, logicalPath);
      const slash = logicalPath.indexOf("/");
      if (slash > 0 && !logicalPath.slice(0, slash).endsWith(".int")) {
        addAlias(sources, `${logicalPath.slice(0, slash)}.int${logicalPath.slice(slash)}`);
      }
      addAlias(sources, basename);
      for (const mount of startupMounts) {
        if (!mount.archive) {continue;}
        if (mount.directory) {
          const prefix = `${mount.directory}/`;
          if (logicalPath.startsWith(prefix)) {
            addAlias(sources, `${mount.archive}/${logicalPath.slice(prefix.length)}`);
          }
        } else if (slash < 0 && (mount.name === "movie" || mount.name === "veff" || (mount.ext && logicalPath.endsWith(`.${mount.ext}`)))) {
          addAlias(sources, `${mount.archive}/${logicalPath}`);
        }
      }
      if (layerIdx > 0 && slash < 0) {
        addOverrideCategoryAliases(sources, logicalPath, startupMounts, hasMovieInt);
      }
      applyListAliases(sources, listRows, true);

      const digestKey = `${item.file.sizeBytes}:${item.file.sha256}`;
      const existing = looseByDigest.get(digestKey);
      if (existing) {
        existing.claimKeys = [...new Set([...existing.claimKeys, item.file.logicalKey])].sort(utf8Compare);
        existing.sources = [...new Set([...existing.sources, ...sources])].sort(utf8Compare);
      } else {
        looseByDigest.set(digestKey, {
          kind: "loose",
          claimKeys: [item.file.logicalKey],
          sources: [...sources].sort(utf8Compare),
          size: item.file.sizeBytes,
          file: item.file,
          locator,
          identitySeed: `loose:${item.file.logicalKey}:${item.file.sha256}`,
        });
      }
    }
  }

  return [...looseByDigest.values(), ...kifClips].sort((a, b) =>
    utf8Compare(a.sources[0], b.sources[0]) || utf8Compare(a.identitySeed, b.identitySeed),
  );
}
