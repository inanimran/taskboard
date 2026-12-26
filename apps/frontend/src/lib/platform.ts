/** Apple keyboards name their modifiers with symbols and use Cmd where others use Ctrl. */
export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const MODIFIERS: Record<string, string> = isMac
  ? { mod: "⌘", meta: "⌘", ctrl: "⌃", shift: "⇧", alt: "⌥" }
  : { mod: "Ctrl", meta: "Meta", ctrl: "Ctrl", shift: "Shift", alt: "Alt" };

const KEY_NAMES: Record<string, string> = {
  escape: "Esc",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

/** Writes one combo the way this platform does: `"mod+k"` is `⌘K` on a Mac and `Ctrl K` elsewhere. */
export function formatKeys(combo: string): string {
  return combo
    .split("+")
    .map((part) => {
      const key = part.trim().toLowerCase();
      return MODIFIERS[key] ?? KEY_NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
    })
    .join(isMac ? "" : " ");
}
