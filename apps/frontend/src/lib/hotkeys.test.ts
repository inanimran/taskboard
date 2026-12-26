import { describe, expect, it, vi } from "vitest";
import { createHotkeyDispatcher, type HotkeyEntry, type KeyEventLike } from "./hotkeys";

function makeEvent(
  key: string,
  mods: Partial<Pick<KeyEventLike, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "repeat">> = {},
): KeyEventLike & { prevented: boolean } {
  const ev = {
    key,
    metaKey: mods.metaKey ?? false,
    ctrlKey: mods.ctrlKey ?? false,
    shiftKey: mods.shiftKey ?? false,
    altKey: mods.altKey ?? false,
    repeat: mods.repeat ?? false,
    defaultPrevented: false,
    prevented: false,
    preventDefault() {
      ev.prevented = true;
      ev.defaultPrevented = true;
    },
  };
  return ev;
}

function makeEntry(
  id: string,
  combo: string,
  handler: () => void,
  overrides: Partial<HotkeyEntry> = {},
): HotkeyEntry {
  return {
    id,
    seq: 1,
    combo,
    enabled: true,
    allowInInputs: false,
    preventDefault: true,
    layer: "default",
    priority: 100,
    allowInOverlay: false,
    handler,
    ...overrides,
  };
}

describe("createHotkeyDispatcher sequences", () => {
  it("fires g h and g c sequences without triggering single-key c", () => {
    const goHome = vi.fn();
    const goCalendar = vi.fn();
    const quickAdd = vi.fn();
    const entries = [
      makeEntry("gh", "g h", goHome, { seq: 1 }),
      makeEntry("gc", "g c", goCalendar, { seq: 2 }),
      makeEntry("c", "c", quickAdd, { seq: 3 }),
    ];

    const dispatcher = createHotkeyDispatcher(1000);

    expect(dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: false, now: 0 })).toBe(
      true,
    );
    expect(dispatcher.hasPending()).toBe(true);
    expect(
      dispatcher.dispatch(makeEvent("h"), entries, { inInput: false, overlayOpen: false, now: 100 }),
    ).toBe(true);
    expect(goHome).toHaveBeenCalledTimes(1);
    expect(goCalendar).not.toHaveBeenCalled();
    expect(quickAdd).not.toHaveBeenCalled();

    dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: false, now: 200 });
    dispatcher.dispatch(makeEvent("c"), entries, { inInput: false, overlayOpen: false, now: 300 });
    expect(goCalendar).toHaveBeenCalledTimes(1);
    expect(quickAdd).not.toHaveBeenCalled();

    // Pressing c alone still fires single-key quickAdd.
    dispatcher.dispatch(makeEvent("c"), entries, { inInput: false, overlayOpen: false, now: 400 });
    expect(quickAdd).toHaveBeenCalledTimes(1);
  });

  it("expires pending sequence after the timeout", () => {
    const goHome = vi.fn();
    const entries = [makeEntry("gh", "g h", goHome)];
    const dispatcher = createHotkeyDispatcher(1000);

    dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: false, now: 0 });
    expect(
      dispatcher.dispatch(makeEvent("h"), entries, { inInput: false, overlayOpen: false, now: 1001 }),
    ).toBe(false);
    expect(goHome).not.toHaveBeenCalled();
  });

  it("does not start or complete sequences in inputs or when an overlay is open", () => {
    const goHome = vi.fn();
    const entries = [makeEntry("gh", "g h", goHome)];
    const dispatcher = createHotkeyDispatcher(1000);

    // Blocked in input
    expect(dispatcher.dispatch(makeEvent("g"), entries, { inInput: true, overlayOpen: false, now: 0 })).toBe(
      false,
    );
    expect(dispatcher.dispatch(makeEvent("h"), entries, { inInput: true, overlayOpen: false, now: 50 })).toBe(
      false,
    );

    // Blocked when overlay is open
    expect(
      dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: true, now: 100 }),
    ).toBe(false);

    // Started before overlay opened, then overlay opens before second key
    dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: false, now: 200 });
    expect(
      dispatcher.dispatch(makeEvent("h"), entries, { inInput: false, overlayOpen: true, now: 250 }),
    ).toBe(false);

    // Started before input focused, then input focused before second key
    dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: false, now: 300 });
    expect(
      dispatcher.dispatch(makeEvent("h"), entries, { inInput: true, overlayOpen: false, now: 350 }),
    ).toBe(false);

    expect(goHome).not.toHaveBeenCalled();
  });

  it("cancels pending sequence on unmatched key and lets single-key hotkeys run", () => {
    const goHome = vi.fn();
    const newTask = vi.fn();
    const entries = [makeEntry("gh", "g h", goHome), makeEntry("n", "n", newTask, { seq: 2 })];
    const dispatcher = createHotkeyDispatcher(1000);

    dispatcher.dispatch(makeEvent("g"), entries, { inInput: false, overlayOpen: false, now: 0 });
    expect(
      dispatcher.dispatch(makeEvent("n"), entries, { inInput: false, overlayOpen: false, now: 50 }),
    ).toBe(true);
    expect(newTask).toHaveBeenCalledTimes(1);
    expect(dispatcher.hasPending()).toBe(false);

    // Following h does not complete the cancelled g h sequence.
    expect(
      dispatcher.dispatch(makeEvent("h"), entries, { inInput: false, overlayOpen: false, now: 100 }),
    ).toBe(false);
    expect(goHome).not.toHaveBeenCalled();
  });
});
