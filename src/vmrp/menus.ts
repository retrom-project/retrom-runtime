import {MR_MENU_RETURN, MR_MENU_SELECT, type VmrpInputAction} from "./input.js";

const MAX_MENU_ITEMS = 256;

type MenuRecord = {
  title: string;
  items: string[];
};

export type MenuBridge = {
  create(title: string, count: number, forcedHandle?: number): number;
  setItem(handle: number, text: string, index: number): number;
  show(handle: number): number;
  refresh(handle: number): number;
  release(handle: number): number;
  handleAction(action: VmrpInputAction): boolean;
  isOpen(): boolean;
  dispose(): void;
};

export function createVmrpMenus(
  hostContainer: HTMLElement,
  onSelect: (index: number) => void,
  onReturn: () => void,
  onVisibilityChange: (open: boolean) => void,
): MenuBridge {
  const doc = hostContainer.ownerDocument;
  const overlay = doc.createElement("div");
  overlay.style.cssText = "position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(10,13,20,0.86);color:#edf0f7;padding:56px 16px 16px;z-index:20;box-sizing:border-box;font-family:sans-serif;font-size:14px;";
  const card = doc.createElement("div");
  card.style.cssText = "width:min(100%,360px);max-height:100%;display:flex;flex-direction:column;gap:10px;background:#141a29;border:1px solid #354058;border-radius:8px;padding:14px;box-sizing:border-box;";
  const heading = doc.createElement("div");
  heading.style.cssText = "font-weight:600;text-align:center;border-bottom:1px solid #354058;padding-bottom:8px;";
  const list = doc.createElement("div");
  list.setAttribute("role", "listbox");
  list.style.cssText = "flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:6px;";
  const footer = doc.createElement("div");
  footer.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;padding-top:4px;";
  const okBtn = doc.createElement("button");
  okBtn.type = "button";
  okBtn.textContent = "确定";
  okBtn.style.cssText = "padding:6px 14px;border:1px solid #7861df;background:#7861df;color:#fff;border-radius:4px;cursor:pointer;";
  const backBtn = doc.createElement("button");
  backBtn.type = "button";
  backBtn.textContent = "返回";
  backBtn.style.cssText = "padding:6px 14px;border:1px solid #46516a;background:#191f2e;color:#edf0f7;border-radius:4px;cursor:pointer;";
  footer.append(okBtn, backBtn);
  card.append(heading, list, footer);
  overlay.append(card);
  hostContainer.append(overlay);

  const menus = new Map<number, MenuRecord>();
  let nextHandle = 1;
  let activeHandle: number | null = null;
  let selectedIndex = 0;

  const activeMenu = (): MenuRecord | null => activeHandle === null ? null : menus.get(activeHandle) ?? null;

  const render = () => {
    const menu = activeMenu();
    if (!menu) {return;}
    heading.textContent = menu.title;
    list.replaceChildren();
    if (menu.items.length === 0) {selectedIndex = 0; return;}
    selectedIndex = Math.max(0, Math.min(menu.items.length - 1, selectedIndex));
    menu.items.forEach((label, index) => {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(index === selectedIndex));
      btn.textContent = label || `选项 ${index + 1}`;
      const selected = index === selectedIndex;
      btn.style.cssText = `text-align:left;padding:7px 10px;border-radius:4px;cursor:pointer;border:1px solid ${selected ? "#7861df" : "#2f384e"};background:${selected ? "#372d69" : "#141a29"};color:#edf0f7;font-size:14px;`;
      btn.addEventListener("click", () => {
        selectedIndex = index;
        render();
        onSelect(index);
      });
      list.append(btn);
    });
  };

  const confirm = () => {
    const menu = activeMenu();
    if (!menu || menu.items.length === 0) {return;}
    onSelect(selectedIndex);
  };

  okBtn.addEventListener("click", confirm);
  backBtn.addEventListener("click", () => {if (activeHandle !== null) {onReturn();}});

  return {
    create(title, count, forcedHandle) {
      if (count < 0 || count > MAX_MENU_ITEMS) {return -1;}
      const handle = forcedHandle && forcedHandle > 0 ? forcedHandle : nextHandle++;
      if (handle >= nextHandle) {nextHandle = handle + 1;}
      menus.set(handle, {title, items: Array.from({length: count}, () => "")});
      return handle;
    },
    setItem(handle, text, index) {
      const menu = menus.get(handle);
      if (!menu || index < 0 || index >= MAX_MENU_ITEMS) {return -1;}
      while (menu.items.length <= index) {menu.items.push("");}
      menu.items[index] = text;
      if (activeHandle === handle) {render();}
      return 0;
    },
    show(handle) {
      if (!menus.has(handle)) {return -1;}
      const wasOpen = activeHandle !== null;
      activeHandle = handle;
      selectedIndex = 0;
      render();
      overlay.style.display = "flex";
      if (!wasOpen) {onVisibilityChange(true);}
      okBtn.focus();
      return 0;
    },
    refresh(handle) {
      if (!menus.has(handle)) {return -1;}
      if (activeHandle === handle) {render();}
      return 0;
    },
    release(handle) {
      menus.delete(handle);
      if (activeHandle === handle) {
        activeHandle = null;
        overlay.style.display = "none";
        onVisibilityChange(false);
      }
      return 0;
    },
    handleAction(action) {
      const menu = activeMenu();
      if (!menu) {return false;}
      if (action === "UP" && menu.items.length > 0) {
        selectedIndex = (selectedIndex - 1 + menu.items.length) % menu.items.length;
        render();
        return true;
      }
      if (action === "DOWN" && menu.items.length > 0) {
        selectedIndex = (selectedIndex + 1) % menu.items.length;
        render();
        return true;
      }
      if (action === "FIRE" || action === "SOFT_LEFT") {confirm(); return true;}
      if (action === "SOFT_RIGHT") {onReturn(); return true;}
      return false;
    },
    isOpen: () => activeHandle !== null,
    dispose() {
      activeHandle = null;
      menus.clear();
      overlay.remove();
    },
  };
}

export {MR_MENU_RETURN, MR_MENU_SELECT};
