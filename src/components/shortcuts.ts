/** Keyboard shortcut labels in the host platform's notation (⌘ on macOS). */
const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.userAgent);

const MAC_SYMBOLS: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥", Enter: "↵" };
const PC_NAMES: Record<string, string> = { Mod: "Ctrl", Enter: "Enter" };

/** `"Shift+Mod+Enter"` → `"⇧⌘↵"` on macOS, `"Shift+Ctrl+Enter"` elsewhere. */
export function shortcutLabel(shortcut: string): string {
  const keys = shortcut.split("+");
  return isMac
    ? keys.map((key) => MAC_SYMBOLS[key] ?? key).join("")
    : keys.map((key) => PC_NAMES[key] ?? key).join("+");
}

/** True when the platform's main modifier (⌘ on macOS, Ctrl elsewhere) is held. */
export function isModKey(event: KeyboardEvent | React.KeyboardEvent): boolean {
  return isMac ? event.metaKey : event.ctrlKey;
}
