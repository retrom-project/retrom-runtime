import {MR_DIALOG_EVENT} from "./input.js";

const MR_DIALOG_OK = 0;
const MR_DIALOG_OK_CANCEL = 1;
const MR_DIALOG_CANCEL = 2;
const MR_DIALOG_KEY_OK = 0;
const MR_DIALOG_KEY_CANCEL = 1;

export function decodeUcs2Be(heap: Uint8Array, ptr: number): string {
  if (!ptr || ptr < 0 || ptr + 1 >= heap.byteLength) {return "";}
  const chars: string[] = [];
  for (let i = ptr; i + 1 < heap.byteLength && chars.length < 4096; i += 2) {
    const code = (heap[i] << 8) | heap[i + 1];
    if (code === 0) {break;}
    chars.push(String.fromCharCode(code));
  }
  return chars.join("");
}

export function encodeUcs2Be(text: string): Uint8Array {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
  const out = new Uint8Array(normalized.length * 2);
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    out[i * 2] = (code >> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

export type DialogBridge = {
  open(title: string, text: string, keyType: number, editable: boolean, maxSize: number): number;
  refresh(title: string, text: string, keyType: number): number;
  close(): number;
  getText(): string;
  isOpen(): boolean;
  dispose(): void;
};

export function createVmrpDialogs(
  hostContainer: HTMLElement,
  onResult: (keyCode: number, text: string | null) => void,
  onVisibilityChange: (open: boolean) => void,
): DialogBridge {
  const doc = hostContainer.ownerDocument;
  const overlay = doc.createElement("div");
  overlay.style.cssText = "position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(10,13,20,0.86);color:#edf0f7;padding:56px 16px 16px;z-index:20;box-sizing:border-box;font-family:sans-serif;font-size:14px;";
  const card = doc.createElement("div");
  card.style.cssText = "width:min(100%,380px);height:min(100%,320px);display:flex;flex-direction:column;gap:10px;background:#141a29;border:1px solid #354058;border-radius:8px;padding:14px;box-sizing:border-box;";
  const heading = doc.createElement("div");
  heading.style.cssText = "font-weight:600;text-align:center;border-bottom:1px solid #354058;padding-bottom:8px;";
  const body = doc.createElement("textarea");
  body.style.cssText = "flex:1;width:100%;resize:none;box-sizing:border-box;background:#101522;color:#edf0f7;border:1px solid #46516a;border-radius:4px;padding:8px;font-size:14px;";
  const footer = doc.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
  const okBtn = doc.createElement("button");
  okBtn.type = "button";
  okBtn.textContent = "确定";
  okBtn.style.cssText = "padding:6px 14px;border:1px solid #7861df;background:#7861df;color:#fff;border-radius:4px;cursor:pointer;";
  const info = doc.createElement("span");
  info.style.cssText = "font-size:12px;color:#9aa6bf;";
  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "取消";
  cancelBtn.style.cssText = "padding:6px 14px;border:1px solid #46516a;background:#191f2e;color:#edf0f7;border-radius:4px;cursor:pointer;";
  footer.append(okBtn, info, cancelBtn);
  card.append(heading, body, footer);
  overlay.append(card);
  hostContainer.append(overlay);

  let opened = false, editableMode = false, limit = 0;

  const configureButtons = (keyType: number) => {
    okBtn.style.display = keyType === MR_DIALOG_OK || keyType === MR_DIALOG_OK_CANCEL ? "" : "none";
    cancelBtn.style.display = keyType === MR_DIALOG_CANCEL || keyType === MR_DIALOG_OK_CANCEL ? "" : "none";
  };

  okBtn.addEventListener("click", () => {
    if (!opened) {return;}
    const value = body.value;
    if (editableMode && limit > 0 && value.length > limit) {return;}
    onResult(MR_DIALOG_KEY_OK, editableMode ? value : null);
  });
  cancelBtn.addEventListener("click", () => {
    if (!opened) {return;}
    onResult(MR_DIALOG_KEY_CANCEL, null);
  });
  body.addEventListener("input", () => {
    if (editableMode) {info.textContent = limit > 0 ? `${body.value.length}/${limit}` : "";}
  });

  return {
    open(title, text, keyType, editable, maxSize) {
      opened = true;
      editableMode = editable;
      limit = maxSize;
      heading.textContent = title;
      body.value = text;
      body.readOnly = !editable;
      info.textContent = editable && maxSize > 0 ? `${text.length}/${maxSize}` : "";
      configureButtons(keyType);
      overlay.style.display = "flex";
      onVisibilityChange(true);
      if (editable) {body.focus();} else {okBtn.focus();}
      return 1234;
    },
    refresh(title, text, keyType) {
      heading.textContent = title;
      body.value = text;
      if (keyType >= 0) {configureButtons(keyType);}
      return 0;
    },
    close() {
      if (opened) {
        opened = false;
        overlay.style.display = "none";
        onVisibilityChange(false);
      }
      return 0;
    },
    getText() {return body.value;},
    isOpen() {return opened;},
    dispose() {
      opened = false;
      overlay.remove();
    },
  };
}

export {MR_DIALOG_EVENT};
