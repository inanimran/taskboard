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
      "taskboard-recent-tasks",
      "taskboard-notes-seen",
      "taskboard:list-open:board-1",
      "taskboard:list-open:board-2",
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
    rememberMention({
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
    expect(getPickedMentions().size).toBe(0);
    expect(cleared).toHaveBeenCalledTimes(1);
  });

  it("also clears task keys when the session expired", async () => {
    const { signOutLocally } = await import("../api/client");
    await import("./taskStorage");
    storage.setItem("taskboard-recent-tasks", "value");
    storage.setItem("taskboard-notes-seen", "value");
    storage.setItem("taskboard:list-open:board-1", "value");
    storage.setItem("taskboard-draft:t1:notes", "value");

    signOutLocally(false);

    expect(storage.getItem("taskboard-recent-tasks")).toBeNull();
    expect(storage.getItem("taskboard-notes-seen")).toBeNull();
    expect(storage.getItem("taskboard:list-open:board-1")).toBeNull();
    expect(storage.getItem("taskboard-draft:t1:notes")).toBe("value");
  });
});
