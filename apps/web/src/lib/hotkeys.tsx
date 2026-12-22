import { createContext, type ReactNode, useContext, useEffect, useId, useRef, useState } from "react";

export type HotkeyLayer = "dialog" | "menu" | "popover" | "selection" | "pane" | "default";

const LAYER_PRIORITY: Record<HotkeyLayer, number> = {
  dialog: 500,
  menu: 400,
  popover: 400,
  selection: 300,
  pane: 200,
  default: 100,
};

export const SEQUENCE_TIMEOUT_MS = 1000;

export type HotkeyOptions = {
  /** Human-readable label shown in the keyboard shortcuts reference. */
  description?: string;
  /** Group name in the shortcuts dialog. */
  group?: string;
  enabled?: boolean;
  allowInInputs?: boolean;
  preventDefault?: boolean;
  /** Explicit overlay layer for precedence (dialog > menu/popover > selection > pane). */
  layer?: HotkeyLayer;
  /** Numeric priority override (higher runs first). Defaults to the layer priority. */
  priority?: number;
  /** Allow firing even when a modal dialog, menu, popover, or listbox is open. */
  allowInOverlay?: boolean;
  /** Asked when the key is pressed; a "no" leaves the key to the next entry, or to the browser. */
  when?: () => boolean;
};

export type KeyEventLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  preventDefault: () => void;
};

export type HotkeyEntry = {
  id: string;
  seq: number;
  combo: string;
  description?: string;
  group?: string;
  enabled: boolean;
  allowInInputs: boolean;
  preventDefault: boolean;
  layer: HotkeyLayer;
  priority: number;
  allowInOverlay: boolean;
  when?: () => boolean;
  handler: (event: KeyboardEvent) => void;
};

type RegisterFn = (entry: Omit<HotkeyEntry, "seq">) => () => void;
type HotkeyEntries = ReadonlyArray<Pick<HotkeyEntry, "id" | "combo" | "description" | "group">>;

const HotkeyRegisterContext = createContext<RegisterFn | null>(null);
const HotkeyListContext = createContext<HotkeyEntries>([]);

const MODIFIER_ONLY_KEYS = new Set(["Shift", "Control", "Meta", "Alt"]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  // A closed select picks its options by typing, so letters there are text as well.
  return target.matches("input, textarea, select, [role=combobox], [role=textbox]");
}

function isOverlayOpen(): boolean {
  if (typeof document === "undefined") return false;
  if (document.body.dataset.tbPaletteOpen === "1") return true;
  return Boolean(
    document.querySelector(
      '[data-tb-overlay="true"][data-state="open"], [data-tb-overlay="true"]:not([data-state]), [role="dialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
    ),
  );
}

function isOverlayLayer(layer: HotkeyLayer): boolean {
  return layer === "dialog" || layer === "menu" || layer === "popover";
}

/** Splits a combo string into space-separated sequence steps (e.g. `"g h"` -> `["g", "h"]`). */
export function parseComboSteps(combo: string): string[] {
  return combo
    .trim()
    .split(/\s+/)
    .map((step) => step.trim().toLowerCase())
    .filter(Boolean);
}

export function matchesCombo(
  event: Pick<KeyEventLike, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  combo: string,
): boolean {
  const parts = combo
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  const keyPart = parts.pop();
  if (!keyPart) return false;

  const needMod = parts.includes("mod");
  const needShift = parts.includes("shift");
  const needAlt = parts.includes("alt");

  const hasMod = event.metaKey || event.ctrlKey;
  if (needMod !== hasMod) return false;
  if (needAlt !== event.altKey) return false;
  // Printable shifted symbols like "?" already carry shiftKey=true without an explicit "shift+" prefix.
  if (needShift && !event.shiftKey) return false;
  if (!needShift && (keyPart.length > 1 || /[a-z]/.test(keyPart)) && event.shiftKey) return false;

  return event.key.toLowerCase() === keyPart;
}

function isEntryEligible(entry: HotkeyEntry, inInput: boolean, overlayOpen: boolean): boolean {
  if (!entry.enabled) return false;
  if (overlayOpen && !entry.allowInOverlay && !isOverlayLayer(entry.layer)) return false;
  if (inInput && !entry.allowInInputs) return false;
  return true;
}

/**
 * Pure dispatcher supporting single-key combos and multi-key sequences (e.g. `"g h"`, `"g c"`).
 * Sequences reset after `timeoutMs` or on any non-matching key, and never fire if an input
 * or overlay becomes active between keys.
 */
export function createHotkeyDispatcher(timeoutMs = SEQUENCE_TIMEOUT_MS) {
  let pending: { steps: string[]; expiresAt: number } | null = null;

  const reset = () => {
    pending = null;
  };

  const dispatch = (
    event: KeyEventLike,
    entries: Iterable<HotkeyEntry>,
    state: { inInput: boolean; overlayOpen: boolean; now?: number },
  ): boolean => {
    if (event.defaultPrevented) return false;
    const now = state.now ?? Date.now();
    if (pending && now > pending.expiresAt) {
      pending = null;
    }

    const ordered = [...entries]
      .filter((entry) => isEntryEligible(entry, state.inInput, state.overlayOpen))
      .sort((a, b) => b.priority - a.priority || b.seq - a.seq);

    if (MODIFIER_ONLY_KEYS.has(event.key)) {
      return false;
    }

    // Check active sequence continuation first.
    if (pending) {
      if (event.repeat) return false;
      const prefix = pending.steps;
      pending = null;

      let matchedPrefix = false;
      for (const entry of ordered) {
        const steps = parseComboSteps(entry.combo);
        if (steps.length <= prefix.length) continue;
        const prefixMatches = prefix.every((p, idx) => {
          const step = steps[idx];
          return step === p;
        });
        if (!prefixMatches) continue;
        const nextStep = steps[prefix.length];
        if (!nextStep || !matchesCombo(event, nextStep)) continue;

        if (steps.length === prefix.length + 1) {
          if (entry.preventDefault) event.preventDefault();
          entry.handler(event as unknown as KeyboardEvent);
          return true;
        }
        matchedPrefix = true;
      }

      if (matchedPrefix) {
        const stepKey = event.key.toLowerCase();
        pending = { steps: [...prefix, stepKey], expiresAt: now + timeoutMs };
        event.preventDefault();
        return true;
      }
    }

    // Single-step combos take precedence if an eligible 1-step entry matches directly.
    for (const entry of ordered) {
      const steps = parseComboSteps(entry.combo);
      if (steps.length !== 1) continue;
      const step = steps[0];
      if (!step || !matchesCombo(event, step) || entry.when?.() === false) continue;
      if (entry.preventDefault) event.preventDefault();
      entry.handler(event as unknown as KeyboardEvent);
      return true;
    }

    // Otherwise check if this key starts an eligible multi-key sequence.
    if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const startsSequence = ordered.some((entry) => {
        const steps = parseComboSteps(entry.combo);
        return steps.length > 1 && steps[0] !== undefined && matchesCombo(event, steps[0]);
      });
      if (startsSequence) {
        pending = { steps: [event.key.toLowerCase()], expiresAt: now + timeoutMs };
        event.preventDefault();
        return true;
      }
    }

    return false;
  };

  return {
    dispatch,
    reset,
    hasPending: () => pending !== null,
  };
}

export function HotkeyProvider({ children }: { children: ReactNode }) {
  const entriesRef = useRef<Map<string, HotkeyEntry>>(new Map());
  const seqRef = useRef(0);
  const [list, setList] = useState<Pick<HotkeyEntry, "id" | "combo" | "description" | "group">[]>([]);

  useEffect(() => {
    const dispatcher = createHotkeyDispatcher();
    const onKeyDown = (event: KeyboardEvent) => {
      dispatcher.dispatch(event, entriesRef.current.values(), {
        inInput: isEditableTarget(event.target),
        overlayOpen: isOverlayOpen(),
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      dispatcher.reset();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const registerRef = useRef<RegisterFn>((entry) => {
    seqRef.current += 1;
    entriesRef.current.set(entry.id, { ...entry, seq: seqRef.current });
    setList(
      [...entriesRef.current.values()]
        .filter((item) => item.enabled && item.description)
        .map(({ id, combo, description, group }) => ({ id, combo, description, group })),
    );
    return () => {
      entriesRef.current.delete(entry.id);
      setList(
        [...entriesRef.current.values()]
          .filter((item) => item.enabled && item.description)
          .map(({ id, combo, description, group }) => ({ id, combo, description, group })),
      );
    };
  });

  return (
    <HotkeyRegisterContext.Provider value={registerRef.current}>
      <HotkeyListContext.Provider value={list}>{children}</HotkeyListContext.Provider>
    </HotkeyRegisterContext.Provider>
  );
}

export function useHotkey(
  combo: string,
  handler: (event: KeyboardEvent) => void,
  options: HotkeyOptions = {},
) {
  const register = useContext(HotkeyRegisterContext);
  const id = useId();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  const enabled = options.enabled ?? true;
  const allowInInputs = options.allowInInputs ?? false;
  const preventDefault = options.preventDefault ?? true;
  const description = options.description;
  const group = options.group;
  const layer = options.layer ?? "default";
  const priority = options.priority ?? LAYER_PRIORITY[layer];
  const allowInOverlay = options.allowInOverlay ?? false;
  const whenRef = useRef(options.when);
  whenRef.current = options.when;

  useEffect(() => {
    if (!register) return;
    return register({
      id,
      combo,
      description,
      group,
      enabled,
      allowInInputs,
      preventDefault,
      layer,
      priority,
      allowInOverlay,
      when: () => whenRef.current?.() ?? true,
      handler: (event) => handlerRef.current(event),
    });
  }, [
    register,
    id,
    combo,
    description,
    group,
    enabled,
    allowInInputs,
    preventDefault,
    layer,
    priority,
    allowInOverlay,
  ]);
}

export function useRegisteredHotkeys() {
  return useContext(HotkeyListContext);
}
