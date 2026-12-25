export type ControlDevice = "keyboard" | "gamepad" | "touch";

export type ControlBindingEntry = {
  action: string;
  keys: readonly string[];
  note?: string;
};

export type ControlGroup = {
  title: string;
  bindings: readonly ControlBindingEntry[];
};

export type ControlScheme = {
  device: ControlDevice;
  label: string;
  summary?: string;
  groups: readonly ControlGroup[];
};

export type ControlGuideVariant = {
  summary: string;
  schemes: readonly ControlScheme[];
  hostShortcuts?: readonly ControlBindingEntry[];
  notes?: readonly string[];
};

export type ControlGuide = ControlGuideVariant & {
  byPlatform?: Readonly<Record<string, ControlGuideVariant>>;
};

export function hostShortcutEntries(
  shortcuts: readonly ("PAUSE" | "MENU")[] | undefined,
): readonly ControlBindingEntry[] {
  const entries: ControlBindingEntry[] = [];
  if (shortcuts?.includes("MENU")) {
    entries.push({action: "打开游戏菜单", keys: ["Esc"]});
  }
  if (shortcuts?.includes("PAUSE")) {
    entries.push({action: "暂停 / 继续", keys: ["P"]});
  }
  return entries;
}
