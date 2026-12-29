import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    if (!Object.hasOwn(this, key)) return;
    delete this[key];
  }
}

let storage: FakeStorage;

beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("task-derived storage on sign-out", () => {
  it("clears task keys and in-memory task copies, but keeps device preferences and drafts", async () => {
    const { signOutLocally } = await import("../api/client");
    const { onTaskStorageCleared } = await import("./taskStorage");
    const { rememberMention, getPickedMentions } = await import("./mentionStore");
    const cleared = vi.fn();
    onTaskStorageCleared(cleared);

    const taskKeys = [
      "taskboard-recent-tasks:user:alex:w1",
      "taskboard-notes-seen:user:alex:w1",
      "taskboard:list-open:user:alex:w1:board-1",
      "taskboard:list-open:user:alex:w1:board-2",
    ];
    const keptKeys = [
      "taskboard-theme",
      "taskboard-sidebar-collapsed",
      "taskboard-pane-width",
      "taskboard-key-uses",
      "taskboard-draft:t1:notes",
      "taskboard-draft:new-board:name",
    ];
    for (const key of [...taskKeys, ...keptKeys]) storage.setItem(key, "value");
    const { openWorkspaceFor } = await import("../testing");
    const { qc } = openWorkspaceFor("alex");
    rememberMention(qc, {
      text: "WEB-1",
      id: "t1",
      identifier: "WEB-1",
      title: "Task",
      status: "open",
      stageId: "s1",
      boardId: "b1",
      deleted: false,
    });

    signOutLocally();

    for (const key of taskKeys) expect(storage.getItem(key)).toBeNull();
    for (const key of keptKeys) expect(storage.getItem(key)).toBe("value");
    expect(getPickedMentions(qc).size).toBe(0);
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("also clears task keys when the session expired", async () => {
    const { signOutLocally } = await import("../api/client");
    await import("./taskStorage");
    storage.setItem("taskboard-recent-tasks:user:alex:w1", "value");
    storage.setItem("taskboard-notes-seen:user:alex:w1", "value");
    storage.setItem("taskboard:list-open:user:alex:w1:board-1", "value");
    storage.setItem("taskboard-draft:t1:notes", "value");

    signOutLocally(false);

    expect(storage.getItem("taskboard-recent-tasks:user:alex:w1")).toBeNull();
    expect(storage.getItem("taskboard-notes-seen:user:alex:w1")).toBeNull();
    expect(storage.getItem("taskboard:list-open:user:alex:w1:board-1")).toBeNull();
    expect(storage.getItem("taskboard-draft:t1:notes")).toBe("value");
  });

  it("clears only the workspace the person lost", async () => {
    const { hearMe, meOf, workspaceOf } = await import("../testing");
    const { openScope } = await import("../api/scope");
    const { listOpenKey, notesSeenKey, recentTasksKey } = await import("./taskStorage");
    const [work, home] = [workspaceOf("w1"), workspaceOf("w2")];
    hearMe(meOf("alex", [work, home]));
    const keysOf = (scope: string) => [recentTasksKey(scope), notesSeenKey(scope), listOpenKey(scope, "b1")];
    const [lost, kept] = [openScope("user:alex", "w1").key, openScope("user:alex", "w2").key];
    for (const key of [...keysOf(lost), ...keysOf(kept)]) storage.setItem(key, "value");
    hearMe(meOf("alex", [home]));
    expect(keysOf(lost).map((key) => storage.getItem(key))).toEqual([null, null, null]);
    expect(keysOf(kept).map((key) => storage.getItem(key))).toEqual(["value", "value", "value"]);
  });
});
