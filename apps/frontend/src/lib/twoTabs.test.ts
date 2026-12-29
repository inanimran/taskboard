import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { FakeStorage } from "../testing";
import { step, stopTest, test } from "../testingSteps";

/** What the tabs of one browser share. Messages reach every other tab at once. */
type Channel = { name: string; onmessage?: (event: { data: unknown }) => void };
let channels: Channel[];
let sent: string[];
/** Messages on their way, while a test holds them back. */
let waiting: (() => void)[] | null;
let storageListeners: ((event: { key: string; newValue: string | null }) => void)[];

beforeEach(() => {
  channels = [];
  sent = [];
  waiting = null;
  storageListeners = [];
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: (typeof storageListeners)[number]) => {
      if (type === "storage") storageListeners.push(listener);
    },
  });
  vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage?: (event: { data: unknown }) => void;
      constructor(readonly name: string) {
        channels.push(this);
      }
      postMessage(data: unknown) {
        for (const other of channels) {
          if (other === this || other.name !== this.name) continue;
          const deliver = () => other.onmessage?.({ data });
          if (waiting) waiting.push(deliver);
          else deliver();
        }
      }
    },
  );
  vi.stubGlobal("fetch", async (url: string) => {
    sent.push(url);
    return new Response(JSON.stringify([{ id: url }]));
  });
});

afterEach(async () => {
  await stopTest();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** The modules of one tab. */
async function loadTab() {
  return {
    ...(await import("../testing")),
    ...(await import("../api/client")),
    ...(await import("../api/scope")),
    ...(await import("../api/queries")),
    ...(await import("../api/keys")),
    ...(await import("./places")),
    ...(await import("./unsavedTexts")),
    ...(await import("./signedOutTexts")),
    ...(await import("../components/task-pane/drafts")),
    ...(await import("../components/quick-add/quickAddField")),
  };
}

// The first time all of it is read and compiled, which can take long next to other tests.
beforeAll(async () => {
  await loadTab();
  vi.resetModules();
}, 120_000);

/** One tab with its own memory, showing one of the two workspaces. */
async function openTab(id: string, slug: string) {
  step();
  vi.resetModules();
  vi.stubGlobal("sessionStorage", new FakeStorage());
  const modules = await loadTab();
  step();
  const work = modules.workspaceOf("w1", { slug: "work", name: "Northstar Labs" });
  const home = modules.workspaceOf("w2", { slug: "home", name: "Personal" });
  const tab = { ...modules, work, home };
  tab.hearMe(tab.meOf("alex", [work, home]));
  tab.rememberWorkspace("alex", slug);
  return { ...tab, scope: tab.openScope("user:alex", id) };
}

const both = async () => [await openTab("w1", "work"), await openTab("w2", "home")] as const;

test("each stay in their own workspace, whichever was opened last", async () => {
  const [one, two] = await both();
  expect(one.readLastWorkspace("alex")).toBe("home");
  const workspaces = [one.work, one.home];
  expect(one.resolvePlace(workspaces, "work", one.work)).toMatchObject({ kind: "open", workspace: one.work });
  expect(two.resolvePlace(workspaces, "home", two.home)).toMatchObject({ kind: "open", workspace: two.home });

  const boards = [one, two].map((tab) => tab.scope.qc.fetchQuery(tab.boardsQuery()));
  expect(await Promise.all(boards)).toEqual([
    [{ id: "/api/v1/workspaces/w1/boards" }],
    [{ id: "/api/v1/workspaces/w2/boards" }],
  ]);
});

test("keep what is typed apart, and each sees the text of the other only in its workspace", async () => {
  const [one, two] = await both();
  new one.QuickAddField(one.scope, "home").set({ text: "For work" });
  new two.QuickAddField(two.scope, "home").set({ text: "For home" });
  expect(new one.QuickAddField(one.scope, "home").get().text).toBe("For work");
  expect(new two.QuickAddField(two.scope, "home").get().text).toBe("For home");
  expect(one.unsavedTexts(one.scope.key).map(({ text }) => text)).toEqual(["For work"]);
  expect(new one.QuickAddField(one.openScope("user:alex", "w2"), "home").get().text).toBe("For home");
});

test("lose one workspace without the other tab losing its page or its text", async () => {
  const [one, two] = await both();
  for (const tab of [one, two]) new tab.QuickAddField(tab.scope, "home").set({ text: tab.scope.id });
  for (const tab of [one, two]) tab.hearMe(tab.meOf("alex", [tab.home]));
  expect([one.scope.lost, two.scope.lost]).toEqual([true, false]);
  one.forgetTexts(one.scope.key);
  expect(two.unsavedTexts(two.scope.key).map(({ text }) => text)).toEqual(["w2"]);
  expect(two.unsavedTexts("user:alex:w1")).toEqual([]);
});

test("both end when one signs out, and nothing of either workspace stays", async () => {
  const [one, two] = await both();
  one.rememberNames("user:alex", [one.work, one.home]);
  for (const tab of [one, two]) new tab.QuickAddField(tab.scope, "home").set({ text: "Secret" });
  one.signOutLocally(true);
  // The other tab still shows its page, but can store nothing any more.
  new two.QuickAddField(two.scope, "home").set({ text: "Secret again" });
  expect(JSON.stringify(localStorage)).not.toMatch(/Secret|Northstar|Personal|work|home/);
});

/** What the tab would show on its sign-in page. */
const shown = () =>
  (JSON.parse(sessionStorage.getItem("taskboard-session-ended") ?? "null")?.texts ?? []) as {
    label: string;
    text: string;
  }[];

test("give somebody back what they were typing in one when the other signs out", async () => {
  const [one, two] = await both();
  new two.QuickAddField(two.scope, "home").set({ text: "Buy stamps", boardId: "b2" });
  two.writeDraft(two.draftKeyIn(two.scope, "t1:comment"), "Already sent");
  two.writeDraft(two.draftKeyIn(two.scope, "t2:comment"), "Sent from the other tab");
  two.writeDraft(two.draftKeyIn(two.scope, "t1:comment"), null);
  const tell = (key: string) => {
    for (const listener of storageListeners) listener({ key, newValue: null });
  };
  one.writeDraft("user:alex:w2:t2:comment", null);
  tell("taskboard-draft:user:alex:w2:t2:comment");

  // Storage changes arrive before the message that says why.
  waiting = [];
  one.signOutLocally(true);
  tell("taskboard-draft:user:alex:w2:quick-add:home");
  for (const deliver of waiting.splice(0)) deliver();
  expect(shown()).toMatchObject([{ label: "Personal · Quick add", text: "Buy stamps" }]);
  expect(JSON.stringify(localStorage)).not.toContain("stamps");

  // The same person signs in again in that tab.
  waiting = null;
  two.signOutLocally();
  two.hearMe(two.meOf("alex", [two.work, two.home]));
  expect(new two.QuickAddField(two.scope, "home").get()).toMatchObject({ text: "Buy stamps", boardId: "b2" });
  expect(shown()).toEqual([]);
});

test("show nothing of it any more once somebody else signs in, in whichever tab", async () => {
  const [one, two] = await both();
  new two.QuickAddField(two.scope, "home").set({ text: "Buy stamps" });
  waiting = [];
  one.signOutLocally(true);
  for (const deliver of waiting.splice(0)) deliver();
  expect(shown()).toHaveLength(1);
  one.hearMe(one.meOf("blair", [one.home]));
  for (const listener of storageListeners) {
    listener({ key: "taskboard-account", newValue: localStorage.getItem("taskboard-account") });
  }
  expect(shown()).toEqual([]);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("stamps");
});

test("keep nothing after signing out on purpose in the tab itself", async () => {
  const { scope, signOutLocally, QuickAddField, sessionEnded } = await openTab("w1", "work");
  new QuickAddField(scope, "home").set({ text: "Buy stamps" });
  signOutLocally(true);
  expect(shown()).toEqual([]);
  expect(sessionEnded()).toBe(false);
});

/** Signs "alex" out in the first tab, and tells the second one. */
function signOutIn(one: Awaited<ReturnType<typeof openTab>>) {
  waiting = [];
  one.signOutLocally(true);
  for (const deliver of waiting.splice(0)) deliver();
  waiting = null;
}

test("give back only what was typed in the tab, not the drafts the other one cleared", async () => {
  const one = await openTab("w1", "work");
  one.writeDraft("user:alex:w2:t1:comment", "Typed long ago");
  const two = await openTab("w2", "home");
  new two.QuickAddField(two.scope, "home").set({ text: "Buy stamps" });
  // The server ends the session of this tab before it has heard from the other one.
  localStorage.setItem("taskboard-signed-out", "user:alex");
  two.signOutLocally();
  signOutIn(one);
  expect(shown().map(({ text }) => text)).toEqual(["Buy stamps"]);
  two.hearMe(two.meOf("alex", [two.work, two.home]));
  expect(two.unsavedTexts("user:alex:w2").map(({ text }) => text)).toEqual(["Buy stamps"]);
});

test("keep a newer draft of the same field, and offer the older text beside it", async () => {
  const [one, two] = await both();
  two.writeDraft("user:alex:w2:t1:comment", "From the second tab");
  signOutIn(one);
  two.signOutLocally();
  // They sign in again in the first tab, and go on with the same comment there.
  one.hearMe(one.meOf("alex", [one.work, one.home]));
  one.writeDraft("user:alex:w2:t1:comment", "Newer");
  two.hearMe(two.meOf("alex", [two.work, two.home]));
  expect(two.readDraft("user:alex:w2:t1:comment")).toBe("Newer");
  expect(two.textsToOffer("user:alex:w2").map(({ label, text }) => [label, text])).toEqual([
    ["Comment", "From the second tab"],
  ]);
});

test("forget the text for good once a page load finds somebody else", async () => {
  const [one, two] = await both();
  new two.QuickAddField(two.scope, "home").set({ text: "Buy stamps" });
  signOutIn(one);
  const kept = sessionStorage;
  localStorage.setItem("taskboard-account", "user:blair");
  vi.resetModules();
  await import("./signedOutTexts");
  expect(JSON.stringify(kept)).not.toContain("stamps");
});
