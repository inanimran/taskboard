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

const me = (id: string) => ({ user: { id, username: id }, token: null });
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
  const { queryClient, signOutLocally } = await import("../../api/client");
  const { queryKeys } = await import("../../api/keys");
  const drafts = await import("./drafts");
  const signIn = (id: string) => queryClient.setQueryData(queryKeys.auth, me(id));
  if (account) signIn(account);
  return { ...drafts, signIn, signOutLocally };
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
