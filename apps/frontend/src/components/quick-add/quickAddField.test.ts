import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeStorage } from "../../testing";

type StorageEventLike = { key: string | null; newValue: string | null };
let tabs: ((event: StorageEventLike) => void)[];

beforeEach(() => {
  tabs = [];
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.stubGlobal("sessionStorage", new FakeStorage());
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: (event: StorageEventLike) => void) => {
      if (type === "storage") tabs.push(listener);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** A browser tab, or a page load: its own copy of the modules, on the storage of the browser. */
async function load() {
  vi.resetModules();
  const testing = await import("../../testing");
  testing.hearMe(testing.meOf("alex", [testing.workspaceOf("w1"), testing.workspaceOf("w2")]));
  const { openScope } = await import("../../api/scope");
  return {
    ...testing,
    ...(await import("../../api/client")),
    ...(await import("../../lib/unsavedTexts")),
    ...(await import("./quickAddField")),
    work: openScope("user:alex", "w1"),
    home: openScope("user:alex", "w2"),
  };
}

/** Tells every tab about a change, as the browser tells the others. */
function tellTabs(name: string) {
  const key = `taskboard-draft:user:alex:w1:quick-add:${name}`;
  for (const tell of tabs) tell({ key, newValue: localStorage.getItem(key) });
}

const empty = { text: "", boardId: null, assigneeId: null, failedId: null, plainDates: [] };

it("brings a text and what was chosen for it back to the place it was typed in, and to no other", async () => {
  const { QuickAddField, work, home, unsavedTexts } = await load();
  const field = new QuickAddField(work, "home");
  const leave = field.attach();
  const plainDates = [
    { start: 0, end: 3 },
    { start: 4, end: 8 },
  ];
  field.set({ text: "Pay rent !high", boardId: "b2", assigneeId: "sam", plainDates });
  leave();

  const typed = { text: "Pay rent !high", boardId: "b2", assigneeId: "sam", failedId: null, plainDates };
  expect(new QuickAddField(work, "home").get()).toEqual(typed);
  for (const place of ["dialog", "calendar:2026-12-30", "b2:s1"]) {
    expect(new QuickAddField(work, place).get()).toEqual(empty);
  }
  expect(new QuickAddField(home, "home").get()).toEqual(empty);
  expect(unsavedTexts(work.key)).toEqual([{ id: "quick-add:home", label: "Quick add", text: typed.text }]);

  // Also after a reload.
  const later = await load();
  expect(new later.QuickAddField(later.work, "home").get()).toEqual(typed);
});

it("ends the edit of a failed add when the field is emptied", async () => {
  const { QuickAddField, work } = await load();
  const field = new QuickAddField(work, "home");
  field.set({ text: "Alpha task", failedId: "f1" });
  field.set({ text: "Alpha task edited" });
  expect(field.get().failedId).toBe("f1");
  field.set({ text: "" });
  field.set({ text: "Something new" });
  expect(field.get().failedId).toBeNull();
});

it("knows which places still hold text", async () => {
  const { QuickAddField, hasQuickAddText, placesWithText, work, home } = await load();
  for (const day of ["2026-12-31", "2026-12-30"]) {
    new QuickAddField(work, `calendar:${day}`).set({ text: `Text of ${day}` });
  }
  new QuickAddField(work, "calendar:2026-12-29").set({ text: "  " });
  expect(placesWithText(work, "calendar:")).toEqual(["2026-12-30", "2026-12-31"]);
  expect(placesWithText(home, "calendar:")).toEqual([]);
  expect(hasQuickAddText(work, "calendar:2026-12-30")).toBe(true);
  expect(hasQuickAddText(work, "calendar:2026-12-29")).toBe(false);
});

it("forgets a text once it was added, emptied or closed, but keeps the board for the next one", async () => {
  const { QuickAddField, work, unsavedTexts } = await load();
  const field = new QuickAddField(work, "home");
  field.set({ text: "Pay rent", boardId: "b2" });
  field.set({ text: "", failedId: null });
  expect(field.get().boardId).toBe("b2");
  expect(unsavedTexts(work.key)).toEqual([]);
  field.set({ text: "Again" });
  field.clear();
  expect(field.get()).toEqual(empty);
  expect(unsavedTexts(work.key)).toEqual([]);
});

it("does not take away or lose what two tabs type in the same place", async () => {
  const one = await load();
  const two = await load();
  const mine = new one.QuickAddField(one.work, "home");
  const theirs = new two.QuickAddField(two.work, "home");
  const leaveMine = mine.attach();
  theirs.attach();

  // The other tab follows until somebody types there.
  mine.set({ text: "From one" });
  tellTabs("home");
  expect(theirs.get().text).toBe("From one");
  theirs.set({ text: "From two" });
  tellTabs("home");
  expect(mine.get().text).toBe("From one");

  // One sends its own: the text of the other stays stored. Then the other is sent.
  mine.set({ text: "" });
  expect(new one.QuickAddField(one.work, "home").get().text).toBe("From two");
  mine.set({ text: "One again" });
  theirs.set({ text: "Two again" });
  theirs.set({ text: "" });
  expect(one.unsavedTexts(one.work.key)).toEqual([]);
  leaveMine();
  expect(new one.QuickAddField(one.work, "home").get().text).toBe("One again");
});

it("leaves nothing behind after signing out, for the next person or in a workspace that was lost", async () => {
  const { QuickAddField, work, home, signOutLocally, forgetTexts, hearMe, meOf, workspaceOf } = await load();
  const lost = new QuickAddField(home, "home");
  const leaveLost = lost.attach();
  lost.set({ text: "Secret plan" });
  hearMe(meOf("alex", [workspaceOf("w1")]));
  forgetTexts(home.key);
  leaveLost();
  expect(JSON.stringify(localStorage)).not.toContain("Secret");

  const field = new QuickAddField(work, "home");
  const leave = field.attach();
  field.set({ text: "Secret plan" });
  signOutLocally(true);
  leave();
  expect(JSON.stringify(localStorage)).not.toContain("Secret");
});

it("does not store the text of the person before under the next one", async () => {
  const { QuickAddField, work, hearMe, meOf } = await load();
  const field = new QuickAddField(work, "home");
  const leave = field.attach();
  field.set({ text: "Secret plan" });
  hearMe(meOf("blair"));
  leave();
  expect(JSON.stringify(localStorage)).not.toContain("Secret");
});
