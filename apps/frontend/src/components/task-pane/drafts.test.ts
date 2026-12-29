import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

let channels: Array<{ onmessage?: (event: { data: unknown }) => void }>;

beforeEach(() => {
  channels = [];
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage?: (event: { data: unknown }) => void;
      constructor() {
        channels.push(this);
      }
      /** Messages arrive when a test delivers them. */
      postMessage() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** One browser tab: its own copy of the modules, on the shared storage. */
async function openTab(account: string | null) {
  vi.resetModules();
  const { signOutLocally } = await import("../../api/client");
  const { hearMe, meOf } = await import("../../testing");
  const drafts = await import("./drafts");
  let person = account ?? "nobody";
  const signIn = (id: string) => {
    person = `user:${id}`;
    hearMe(meOf(id));
  };
  if (account) signIn(account);
  /** What a field of the workspace on screen would read and write. */
  const keyOf = (name: string, workspace = "w1") => `${person}:${workspace}:${name}`;
  return {
    ...drafts,
    signIn,
    signOutLocally,
    readDraft: (name: string, workspace?: string) => drafts.readDraft(keyOf(name, workspace)),
    writeDraft: (name: string, value: string | null, workspace?: string) =>
      drafts.writeDraft(keyOf(name, workspace), value),
  };
}

it("keeps the drafts of the person signed in when a slow tab learns of them late", async () => {
  const slow = await openTab("carol");
  slow.writeDraft("t1:title", "Carol's title");
  const tab = await openTab("carol");
  tab.signOutLocally(true);
  tab.signIn("erin");
  tab.writeDraft("t1:comment", "Erin's comment");

  // The slow tab still shows Carol: it may neither read nor overwrite what Erin typed.
  expect(slow.readDraft("t1:comment")).toBeNull();
  slow.writeDraft("t1:comment", "Carol's comment");
  expect(tab.readDraft("t1:comment")).toBe("Erin's comment");

  slow.signIn("erin");
  expect(slow.readDraft("t1:comment")).toBe("Erin's comment");
  expect(tab.readDraft("t1:comment")).toBe("Erin's comment");
  // Nothing of Carol's is left in the browser.
  expect(JSON.stringify(localStorage)).not.toContain("Carol");
});

it("ignores a sign-out that arrives after somebody else signed in", async () => {
  const slow = await openTab("carol");
  slow.signIn("erin");
  slow.writeDraft("t1:comment", "Erin's comment");
  channels[0]?.onmessage?.({ data: { signedOut: "user:carol" } });
  slow.writeDraft("t1:title", "Erin's title");
  expect(slow.readDraft("t1:comment")).toBe("Erin's comment");
  expect(slow.readDraft("t1:title")).toBe("Erin's title");
});

it("leaves everybody's drafts alone when a tab that knows no account is signed out", async () => {
  const unknown = await openTab(null);
  unknown.writeDraft("t1:title", "Nobody's title");
  const tab = await openTab("erin");
  tab.writeDraft("t1:comment", "Erin's comment");
  unknown.signOutLocally(true);
  expect(unknown.readDraft("t1:title")).toBeNull();
  expect(tab.readDraft("t1:comment")).toBe("Erin's comment");
});

it("keeps the drafts of two workspaces apart, and clears only the one that is left", async () => {
  const tab = await openTab("carol");
  tab.writeDraft("new-board:name", "Website", "w1");
  tab.writeDraft("new-board:name", "Garden", "w2");
  tab.writeDraft("t1:comment", "For the garden", "w2");
  expect(tab.readDraft("new-board:name", "w1")).toBe("Website");
  expect(tab.scopesWithDrafts("user:carol").sort()).toEqual(["user:carol:w1", "user:carol:w2"]);
  expect(tab.unsentDrafts("user:carol:w2").map(({ name, value }) => [name, value])).toEqual([
    ["new-board:name", "Garden"],
    ["t1:comment", "For the garden"],
  ]);

  tab.clearDrafts("user:carol:w2");
  expect(tab.hasUnsavedDraftText("user:carol:w2")).toBe(false);
  expect(tab.readDraft("new-board:name", "w1")).toBe("Website");
  expect(tab.hasUnsavedDraftText()).toBe(true);
});
