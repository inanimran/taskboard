import type { DefaultStage, Settings } from "@taskboard/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StorageChange = { key: string; newValue: string | null };

/** Like the browser's: the stored keys are its own properties. */
class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
    writes.push({ key, newValue: value });
  }
  removeItem(key: string) {
    if (!Object.hasOwn(this, key)) return;
    delete this[key];
    writes.push({ key, newValue: null });
  }
}

const PREFIX = "taskboard-draft:nobody:default-stage:";
const list = (...names: string[]): DefaultStage[] => names.map((name) => ({ name, color: null }));
let storage: FakeStorage;
/** Every change to the storage, in order. */
let writes: StorageChange[];

const draftKeys = () => Object.keys(storage).filter((key) => key.startsWith(PREFIX));
const draftOf = (id: string) => JSON.parse(String(storage.getItem(`${PREFIX}${id}`)));

/** One browser tab: its own copy of the modules, on the shared storage. */
async function openTab(...stages: string[]) {
  let hear: (event: StorageChange) => void = () => undefined;
  vi.stubGlobal("window", {
    addEventListener: (_type: string, listener: typeof hear) => {
      hear = listener;
    },
  });
  vi.resetModules();
  const { api, queryClient: qc } = await import("../../api/client");
  const { cachedDefaultStages } = await import("../../api/defaultStages");
  const { queryKeys } = await import("../../api/keys");
  const drafts = await import("../task-pane/drafts");
  const logic = await import("./defaultStages");
  const store = await import("./stageListStore");

  const answers: { answer: () => void; fail: () => void }[] = [];
  const settingsOf = (defaultStages: DefaultStage[]): Settings => ({
    personal: { timezone: "UTC", timeFormat: "auto", defaultBoardId: null, agentSeenAt: null },
    shared: { timezone: "UTC", defaultStages },
  });
  vi.spyOn(api.settings, "update").mockImplementation(
    (patch) =>
      new Promise((resolve, reject) => {
        const defaultStages = patch.shared?.defaultStages ?? [];
        answers.push({
          answer: () => resolve(settingsOf(defaultStages)),
          fail: () => reject(new Error("offline")),
        });
      }),
  );
  qc.setQueryData(queryKeys.settings, settingsOf(list(...stages)));
  const saved = () => cachedDefaultStages(qc) ?? [];
  store.openStageList(saved());

  return {
    ...logic,
    ...store,
    ...drafts,
    answers,
    qc,
    keys: queryKeys,
    hear: (event: StorageChange) => hear(event),
    /** Opens Settings, also again after leaving it. */
    open: () => store.openStageList(saved()),
    send: (next: Parameters<typeof store.sendStageList>[1]) => store.sendStageList(qc, next),
    saved: () => saved().map((stage) => stage.name),
    names: () => store.readStageList().rows.map((row) => row.stage.name),
    drafts: () => store.readStageList().rows.map((row) => row.draft),
    newNames: () => store.readStageList().newNames,
    idAt: (index: number) => store.readStageList().rows[index]?.id ?? "",
    type: (id: string, text: string) => store.setStageList(logic.setText(store.readStageList(), id, text)),
    typeNew: (id: string, text: string) => {
      const now = store.readStageList();
      store.setStageList({ ...now, newNames: [...now.newNames, { id, text, failed: false }] });
    },
  };
}

beforeEach(() => {
  writes = [];
  storage = new FakeStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("BroadcastChannel", undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.resetModules();
});

describe("stored drafts", () => {
  it("are found by prefix, oldest first, without expired or broken ones", async () => {
    const { readDraftRecords, writeDraftRecord } = await openTab("A");
    vi.useFakeTimers({ now: 10_000 });
    writeDraftRecord("default-stage:late", { value: "late" });
    vi.setSystemTime(5_000);
    writeDraftRecord("default-stage:early", { value: "early", base: "0:A" });
    writeDraftRecord("task:notes", { value: "other" });
    storage.setItem(`${PREFIX}broken`, "{");
    storage.setItem(`${PREFIX}expired`, JSON.stringify({ value: "old", savedAt: -8 * 24 * 60 * 60 * 1000 }));
    const found = readDraftRecords("default-stage:");
    expect([...found.keys()]).toEqual(["early", "late"]);
    expect(found.get("early")).toMatchObject({ value: "early", base: "0:A" });
  });
});

describe("opening the list", () => {
  it("gives stored names back to their stage and keeps one draft for each", async () => {
    const before = await openTab("A", "B");
    const id = before.idAt(1);
    before.type(id, "Mine");
    before.typeNew("N", "Review");

    const after = await openTab("A", "B");
    expect(after.drafts()).toEqual([null, "Mine"]);
    expect(after.idAt(1)).toBe(id);
    expect(after.newNames()).toEqual([{ id: "N", text: "Review", failed: true }]);
    expect(draftKeys().sort()).toEqual([`${PREFIX}${id}`, `${PREFIX}N`].sort());
  });
});

describe("saving the list", () => {
  it("keeps the name stored until the server has it", async () => {
    const tab = await openTab("A", "B");
    const id = tab.idAt(1);
    tab.type(id, "Mine");
    const saving = tab.send(tab.applyNames(tab.readStageList(), id));
    expect(draftOf(id)).toMatchObject({ value: "Mine", sent: "Mine" });
    tab.answers[0]?.answer();
    await saving;
    expect(tab.names()).toEqual(["A", "Mine"]);
    expect(draftKeys()).toEqual([]);
  });

  it("shows a new stage once after leaving Settings and coming back during its save", async () => {
    const tab = await openTab("A", "B");
    tab.typeNew("N", "Review");
    const saving = tab.send(tab.applyNames(tab.readStageList(), "N"));
    tab.open();
    expect(tab.names()).toEqual(["A", "B", "Review"]);
    tab.answers[0]?.answer();
    await saving;
    expect(tab.names()).toEqual(["A", "B", "Review"]);
    expect(tab.newNames()).toEqual([]);
    expect(draftKeys()).toEqual([]);
  });

  it("offers a new stage once when its save fails after leaving Settings and coming back", async () => {
    const tab = await openTab("A", "B");
    tab.typeNew("N", "Review");
    const saving = tab.send(tab.applyNames(tab.readStageList(), "N"));
    tab.open();
    tab.answers[0]?.fail();
    await expect(saving).rejects.toThrow("offline");
    expect(tab.saved()).toEqual(["A", "B"]);
    expect(tab.names()).toEqual(["A", "B"]);
    expect(tab.newNames()).toEqual([{ id: "N", text: "Review", failed: true }]);
    expect(draftKeys()).toEqual([`${PREFIX}N`]);
  });
});

describe("following another tab", () => {
  /** Two tabs with the same unsaved name, whose stage has another place in each. */
  async function twoTabs() {
    const first = await openTab("A", "B");
    const id = first.idAt(1);
    first.type(id, "Mine");
    const second = await openTab("B", "A");
    first.followStoredText(id, () => false);
    return { first, second, id };
  }

  it("shows its text without writing back a place that only differs here", async () => {
    const { first, second, id } = await twoTabs();
    second.followStoredText(id, () => false);
    writes = [];
    first.type(id, "Mine 2");
    expect(writes).toHaveLength(1);
    for (const change of [...writes]) second.hear(change);
    expect(second.drafts()).toEqual(["Mine 2", null]);
    expect(second.readStageList().rows[0]?.failed).toBe(true);
    second.setStageList({ ...second.readStageList() });
    expect(writes).toHaveLength(1);
  });

  it("drops the text when the other tab saved it, but not while it is edited here", async () => {
    const { first, second, id } = await twoTabs();
    let editing = true;
    second.followStoredText(id, () => editing);
    first.setStageList(first.setText(first.readStageList(), id, null));
    const removed = { key: `${PREFIX}${id}`, newValue: null };
    second.hear(removed);
    expect(second.drafts()).toEqual(["Mine", null]);
    editing = false;
    second.hear(removed);
    expect(second.drafts()).toEqual([null, null]);
    expect(draftKeys()).toEqual([]);
  });
});

describe("changing accounts", () => {
  it("drops the previous account's stages and unsaved names when another account signs in", async () => {
    const tab = await openTab("A", "B");
    const user = (userId: string) => ({
      id: userId,
      username: userId,
      email: `${userId}@example.com`,
      role: "member",
      disabledAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    tab.qc.setQueryData(tab.keys.auth, { user: user("alex"), token: null });
    const stored = () => Object.keys(storage).filter((key) => key.includes(":default-stage:"));
    const id = tab.idAt(1);
    tab.type(id, "Mine");
    tab.typeNew("N", "Review");
    expect(tab.names()).toEqual(["A", "B"]);
    expect(stored().length).toBeGreaterThan(0);

    tab.qc.setQueryData(tab.keys.auth, { user: user("blair"), token: null });

    expect(tab.names()).toEqual([]);
    expect(tab.newNames()).toEqual([]);
    expect(stored()).toEqual([]);
  });
});
