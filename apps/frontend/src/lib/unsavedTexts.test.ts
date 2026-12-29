import type { Task } from "@taskboard/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { QuickCreateVars } from "../api/hooks/quickAdd";

/** Like the browser's: the stored keys are its own properties. */
class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}

beforeEach(() => {
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.stubGlobal("sessionStorage", new FakeStorage());
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** A page load: its own copy of the modules, on the storage of the browser. */
async function load() {
  vi.resetModules();
  return {
    ...(await import("./unsavedTexts")),
    ...(await import("../testing")),
    ...(await import("../api/scope")),
    ...(await import("../components/task-pane/drafts")),
    ...(await import("../components/task-pane/autosave")),
    ...(await import("../components/quick-add/failedAdds")),
    ...(await import("../api/keys")),
  };
}

it("names a text by where it was typed", async () => {
  const { describeDraft } = await load();
  expect(describeDraft({ name: "t1:comment", task: "WEB-12" })).toBe("WEB-12 · Comment");
  expect(describeDraft({ name: "t1:notes", task: "WEB-12" })).toBe("WEB-12 · Notes");
  expect(describeDraft({ name: "t1:property:p1" })).toBe("Property");
  expect(describeDraft({ name: "new-board:name" })).toBe("New board");
  expect(describeDraft({ name: "typed:Quick add:1" })).toBe("Quick add");
});

it("still has every unsaved text after losing a workspace and reloading, until it is left", async () => {
  const before = await load();
  const [work, home] = [
    before.workspaceOf("w1", { name: "Northstar Labs" }),
    before.workspaceOf("w2", { name: "Personal" }),
  ];
  const me = before.meOf("alex", [work, home]);
  before.hearMe(me);
  before.rememberNames("user:alex", me.workspaces);
  const scope = before.openScope("user:alex", "w1");
  const other = before.openScope("user:alex", "w2");
  scope.qc.setQueryData(before.queryKeys.task("t1"), { id: "t1", identifier: "WEB-12" } as Task);
  before.writeDraft(before.draftKeyIn(scope, "t1:comment"), "Checked the logs");
  before.writeDraft(before.draftKeyIn(other, "t9:comment"), "At home");
  const vars = { input: { title: "Buy milk", boardId: "b1" } } as unknown as QuickCreateVars;
  before.failedAddsOf(scope.key).keep({ place: "home", text: "Buy milk", message: "offline", vars });

  // Another person's own drafts and the other workspace's are not part of it.
  before.hearMe(before.meOf("alex", [home]));
  const after = await load();
  const left = after.leftBehindTexts("user:alex", [home]);
  expect(left).toEqual([
    {
      scope: "user:alex:w1",
      name: "Northstar Labs",
      reason: "removed",
      texts: [
        { id: "t1:comment", label: "WEB-12 · Comment", text: "Checked the logs" },
        { id: expect.stringContaining("failed:"), label: "Quick add", text: "Buy milk" },
      ],
    },
  ]);
  expect(after.leftBehindTexts("user:blair", [])).toEqual([]);

  after.forgetTexts("user:alex:w1");
  expect(after.leftBehindTexts("user:alex", [home])).toEqual([]);
  expect(after.unsavedTexts("user:alex:w2").map(({ text }) => text)).toEqual(["At home"]);
});

it("does not store a text again when its field closes after the workspace was left", async () => {
  const { openWorkspaceFor, draftKeyIn, openSession, unsavedTexts, forgetTexts } = await load();
  const scope = openWorkspaceFor("alex");
  const session = openSession(draftKeyIn(scope, "t1:notes"), "old");
  const close = session.attach();
  session.type("typed here");
  expect(unsavedTexts(scope.key).map(({ text }) => text)).toEqual(["typed here"]);
  forgetTexts(scope.key);
  session.flush();
  close();
  expect(unsavedTexts(scope.key)).toEqual([]);
});
