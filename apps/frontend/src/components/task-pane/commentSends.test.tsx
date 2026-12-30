// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { step, stopTest, test, until } from "../../testingSteps";

/** A comment that reached the server, which answers when the test says so. */
type Request = {
  body: string;
  key: string;
  /** `lost`: it is saved, but the answer does not arrive. */
  answer: (how: "saved" | "refused" | "lost" | "signed out" | "deleted") => Promise<void>;
};
let requests: Request[];
let saved: { id: string; body: string; key: string }[];
let roots: Root[];
let listening: Parameters<typeof window.addEventListener>[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("BroadcastChannel", undefined);
  requests = [];
  saved = [];
  roots = [];
  listening = [];
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((...args: (typeof listening)[number]) => {
    listening.push(args);
    listen(...args);
  });
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    if (init.method !== "POST" || !url.endsWith("/comments")) return Promise.resolve(Response.json([]));
    const { body } = JSON.parse(String(init.body)) as { body: string };
    const key = String(new Headers(init.headers).get("Idempotency-Key"));
    return new Promise<Response>((resolve, reject) => {
      requests.push({
        body,
        key,
        answer: async (how) => {
          await act(async () => {
            const error = (status: number, code: string) =>
              resolve(Response.json({ error: { code, message: "No" } }, { status }));
            if (how === "refused") return error(500, "internal");
            if (how === "deleted") return error(404, "not_found");
            if (how === "signed out") return error(401, "unauthorized");
            let comment = saved.find((item) => item.key === key);
            if (!comment) {
              comment = { id: `c${saved.length + 1}`, body, key };
              saved.push(comment);
            }
            const createdAt = new Date().toISOString();
            if (how === "lost") return reject(new TypeError("Failed to fetch"));
            resolve(Response.json({ ...comment, taskId: "t1", authorUserId: "alex", createdAt }));
          });
        },
      });
    });
  });
});

afterEach(async () => {
  await stopTest();
  await closeTabs();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function closeTabs(): Promise<void> {
  await act(async () => {
    for (const root of roots) root.unmount();
  });
  roots = [];
  // Otherwise the modules of a closed tab would go on hearing the others.
  for (const args of listening) window.removeEventListener(...args);
  listening = [];
  vi.resetModules();
}

type Modules = typeof import("./commentSends") & typeof import("./useSendComments");
type Field = ReturnType<Modules["useCommentField"]>;
type SendField = ReturnType<Modules["useSendComments"]>["sendField"];

/** What the task pane does with the field, without its looks. */
function Page({
  modules,
  onRender,
}: {
  modules: Modules;
  onRender: (field: Field, send: SendField) => void;
}) {
  onRender(modules.useCommentField("t1"), modules.useSendComments().sendField);
  return <modules.ResumeComments />;
}

type Listed = NonNullable<Parameters<Modules["useNotArrived"]>[1]>[number];

/** What History shows as on its way. */
function Sending({
  modules,
  comments,
  onRender,
}: {
  modules: Modules;
  comments: Listed[];
  onRender: (texts: string[]) => void;
}) {
  onRender(modules.useNotArrived("t1", comments, "alex").map(({ text }) => text));
  return null;
}

/** Opens the task in a new tab, which has its own copy of the modules. The same `tab` again is a reload. */
async function openTab(tab = "one", person = "alex") {
  step();
  vi.resetModules();
  sessionStorage.setItem("taskboard-tab", tab);
  const modules = {
    ...(await import("../../testing")),
    ...(await import("../../api/client")),
    ...(await import("../../lib/workspace")),
    ...(await import("../../lib/unsavedTexts")),
    ...(await import("../../ui")),
    ...(await import("./commentSends")),
    ...(await import("./drafts")),
    ...(await import("./useSendComments")),
  };
  const { WorkspaceProvider, ToastProvider } = modules;
  const workspace = modules.workspaceOf("w1");
  const scope = modules.openWorkspaceFor(person, workspace);
  let field: Field | undefined;
  let sendField: SendField | undefined;
  const onRender = (nextField: Field, nextSend: SendField) => {
    field = nextField;
    sendField = nextSend;
  };
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  await act(async () =>
    root.render(
      <ToastProvider>
        <WorkspaceProvider workspace={workspace} scope={scope}>
          <Page modules={modules} onRender={onRender} />
        </WorkspaceProvider>
      </ToastProvider>,
    ),
  );
  const current = () => field as Field;
  return {
    ...modules,
    scope,
    type: (text: string) => act(async () => current().setText(text)),
    send: (text?: string) =>
      act(async () => {
        if (text !== undefined) current().setText(text);
        void sendField?.(current().key, "t1");
      }),
    text: () => current().text,
    sending: () => current().sending.map((message) => message.text),
  };
}

const request = async (index: number): Promise<Request> => {
  await until(() => expect(requests.length).toBeGreaterThan(index));
  return requests[index] as Request;
};
const bodies = () => saved.map(({ body }) => body);
const storedDrafts = () => Object.keys(localStorage).filter((key) => key.startsWith("taskboard-draft:"));

/** What the browser tells the other tabs after a change of the storage. */
const tellTabs = (key: string) =>
  act(async () => {
    const name = `taskboard-draft:${key}`;
    window.dispatchEvent(new StorageEvent("storage", { key: name, newValue: localStorage.getItem(name) }));
  });

test("empties the field at once and sends several in the order they were written", async () => {
  const tab = await openTab();
  await tab.send("First");
  await tab.send("Second");
  expect(tab.text()).toBe("");
  expect(tab.sending()).toEqual(["First", "Second"]);
  const first = await request(0);
  expect(requests).toHaveLength(1);
  await first.answer("saved");
  await (await request(1)).answer("saved");
  await until(() => expect(tab.sending()).toEqual([]));
  expect(bodies()).toEqual(["First", "Second"]);
  expect(storedDrafts()).toEqual([]);
});

test("puts a comment that failed above what was typed since, and sends each again as its own", async () => {
  const tab = await openTab();
  await tab.send("First");
  await tab.send("Second");
  await tab.type("Third");
  await (await request(0)).answer("refused");
  await (await request(1)).answer("refused");
  await until(() => expect(tab.text()).toBe("First\n\nSecond\n\nThird"));
  await tab.send();
  for (const index of [2, 3, 4]) await (await request(index)).answer("saved");
  await until(() => expect(tab.sending()).toEqual([]));
  expect(bodies()).toEqual(["First", "Second", "Third"]);
  expect(requests.slice(2, 4).map(({ key }) => key)).toEqual(requests.slice(0, 2).map(({ key }) => key));
});

test("sends the second when the first fails, and keeps the first when the second does", async () => {
  const tab = await openTab();
  await tab.send("First");
  await tab.send("Second");
  await (await request(0)).answer("refused");
  await (await request(1)).answer("saved");
  await until(() => expect(tab.sending()).toEqual([]));
  expect([tab.text(), bodies()]).toEqual(["First", ["Second"]]);

  await tab.send();
  await tab.send("Fourth");
  await (await request(2)).answer("saved");
  await (await request(3)).answer("refused");
  await until(() => expect(tab.sending()).toEqual([]));
  expect([tab.text(), bodies()]).toEqual(["Fourth", ["Second", "First"]]);
});

test("makes no second comment when only the answer was lost, also after a reload", async () => {
  const before = await openTab();
  await before.send("Paid the invoice");
  await (await request(0)).answer("lost");
  // A page that is closing sees the same, and must leave it to the next one.
  expect(before.sending()).toEqual(["Paid the invoice"]);
  await until(() => expect(before.text()).toBe("Paid the invoice"));
  await closeTabs();
  const tab = await openTab();
  expect(tab.text()).toBe("Paid the invoice");
  await tab.send(`${tab.text()}\n\nAnd the other one`);
  for (const index of [1, 2]) await (await request(index)).answer("saved");
  await until(() => expect(tab.sending()).toEqual([]));
  expect(bodies()).toEqual(["Paid the invoice", "And the other one"]);
});

test("goes on with what was on its way when the page is reloaded", async () => {
  const before = await openTab();
  await before.send("First");
  await before.send("Second");
  await before.type("Half a");
  await closeTabs();
  const tab = await openTab();
  expect([tab.text(), tab.sending()]).toEqual(["Half a", ["First", "Second"]]);
  await (await request(1)).answer("saved");
  await (await request(2)).answer("saved");
  await until(() => expect(tab.sending()).toEqual([]));
  expect(bodies()).toEqual(["First", "Second"]);
  expect(requests[1]?.key).toBe(requests[0]?.key);
  expect(tab.text()).toBe("Half a");
});

test("leaves alone what another tab is sending, and takes over from one that was closed", async () => {
  const one = await openTab("one");
  await one.send("From one");
  const { key } = await request(0);
  const two = await openTab("two");
  expect(two.sending()).toEqual([]);
  expect(two.takeAbandoned(two.scope.key).later).toBe(true);
  const found = two.takeAbandoned(two.scope.key, Date.now() + two.ABANDONED_MS + 1).found;
  expect(found.map(({ message }) => [message.text, message.key])).toEqual([["From one", key]]);
});

test("puts back one text only when two tabs send the same comment and both fail", async () => {
  const one = await openTab("one");
  await one.send("From one");
  const two = await openTab("two");
  const [taken] = two.takeAbandoned(two.scope.key, Date.now() + two.ABANDONED_MS + 1).found;
  if (!taken) throw new Error("Nothing was taken over");
  await act(async () => two.commentFailed(taken.key, taken.message.id));
  await (await request(0)).answer("refused");
  await until(() => expect(one.sending()).toEqual([]));
  await tellTabs(taken.key);
  expect([one.text(), two.text()]).toEqual(["From one", "From one"]);
});

test("keeps what is typed in one tab below a comment that came back in another", async () => {
  const one = await openTab("one");
  const two = await openTab("two");
  await one.send("From one");
  await two.type("Typed in two");
  await (await request(0)).answer("refused");
  await tellTabs(one.commentKey(one.scope.key, "t1"));
  expect(two.text()).toBe("From one\n\nTyped in two");
});

test("keeps the text when the task was deleted meanwhile", async () => {
  const tab = await openTab();
  await tab.send("Too late");
  await (await request(0)).answer("deleted");
  await until(() => expect(tab.text()).toBe("Too late"));
  expect(tab.unsavedTexts(tab.scope.key).map(({ text }) => text)).toEqual(["Too late"]);
});

test("keeps nothing of it when the person signs out, or somebody else signs in", async () => {
  for (const leave of ["signs out", "is another"]) {
    const tab = await openTab();
    await tab.send("Secret plan");
    await tab.type("Secret too");
    expect(tab.hasUnsavedText()).toBe(true);
    await act(async () => {
      if (leave === "signs out") tab.signOutLocally(true);
      else tab.hearMe(tab.meOf("blair"));
    });
    await (await request(requests.length - 1)).answer("refused");
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Secret");
    await closeTabs();
    const next = await openTab("one", "blair");
    expect([next.text(), next.sending()]).toEqual(["", []]);
    await closeTabs();
    localStorage.clear();
  }
});

test("waits for the same person when the session ends on the way", async () => {
  const tab = await openTab();
  await act(async () => tab.holdRequests());
  await act(async () => tab.releaseRequests());
  await tab.send("First");
  const first = await request(0);
  await act(async () => tab.holdRequests());
  await first.answer("signed out");
  expect([tab.sending(), tab.text()]).toEqual([["First"], ""]);
  await act(async () => {
    tab.hearMe(tab.meOf("alex"));
    tab.releaseRequests();
  });
  const again = await request(1);
  expect(again.key).toBe(first.key);
  await again.answer("saved");
  await until(() => expect(tab.sending()).toEqual([]));
  expect(bodies()).toEqual(["First"]);
});

test("is unsent text again when the workspace is lost, and does not hold up later ones", async () => {
  const tab = await openTab();
  await tab.send("First");
  await tab.send("Second");
  await tab.type("Third");
  await act(async () => tab.hearMe(tab.meOf("alex", [])));
  expect(tab.unsavedTexts(tab.scope.key).map(({ text }) => text)).toEqual(["First\n\nSecond\n\nThird"]);
  const ran = vi.fn(async () => {});
  await tab.inTurn(tab.commentKey(tab.scope.key, "t1"), ran);
  expect(ran).toHaveBeenCalled();
});

test("loses no text when the storage is full", async () => {
  const tab = await openTab();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  await tab.send("First");
  await (await request(0)).answer("refused");
  await until(() => expect(tab.text()).toBe("First"));
});

/** Changes what is stored of the only comment on its way. */
function changeStored(change: (record: { savedAt: number; picked: { tab: string } }) => void): void {
  const name = storedDrafts().find((key) => key.includes(":sending:")) ?? "";
  const record = JSON.parse(localStorage.getItem(name) ?? "");
  change(record);
  localStorage.setItem(name, JSON.stringify(record));
}

test("takes over a comment from before the clock was set back", async () => {
  const one = await openTab("one");
  await one.send("From one");
  await request(0);
  await closeTabs();
  changeStored((record) => {
    record.savedAt = Date.now() + 3_600_000;
  });
  const two = await openTab("two");
  expect(two.sending()).toEqual(["From one"]);
});

test("notices a comment that a tab leaves while this one is open already", async () => {
  const one = await openTab("one");
  const two = await openTab("two");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  await one.send("From one");
  const { key } = await request(0);
  const name = storedDrafts()[0]?.slice("taskboard-draft:".length) ?? "";
  await tellTabs(name);
  expect(two.sending()).toEqual([]);
  // It is closed now: it neither renews its comment nor hears an answer.
  await act(async () => roots.shift()?.unmount());
  one.clearDrafts("nobody");
  changeStored((record) => {
    record.savedAt = Date.now();
    record.picked.tab = "closed";
  });
  await act(async () => void vi.advanceTimersByTime(40_000));
  vi.useRealTimers();
  expect(two.sending()).toEqual(["From one"]);
  expect((await request(1)).key).toBe(key);
});

test("shows a suggested answer as on its way, and never puts it into the field", async () => {
  const tab = await openTab();
  const { showPicked, commentKey, scope } = tab;
  const key = commentKey(scope.key, "t1");
  const answer: Listed = { id: "c1", body: "Yes", authorUserId: "alex", authorLabel: null };
  const { QueryClientProvider } = await import("@tanstack/react-query");
  let shown: string[] = [];
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  const render = (comments: Listed[]) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={scope.qc}>
          <Sending
            modules={tab}
            comments={comments}
            onRender={(texts) => {
              shown = texts;
            }}
          />
        </QueryClientProvider>,
      ),
    );
  await render([]);
  let settle: ReturnType<typeof showPicked> = () => {};
  await act(async () => {
    settle = showPicked(key, "Yes");
  });
  expect(shown).toEqual(["Yes"]);
  expect(storedDrafts()).toEqual([]);
  await render([answer]);
  expect(shown).toEqual([]);
  await render([]);
  await act(async () => settle(null));
  expect(shown).toEqual([]);
});

test("puts comments nobody could send for a week back as text, and sends that anew", async () => {
  const one = await openTab("one");
  await one.send("First");
  await one.send("Second");
  await one.type("Third");
  const { key } = await request(0);
  await closeTabs();
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: now + 8 * 24 * 60 * 60 * 1000 });
  // Third was typed a week ago as well, so it is gone.
  const two = await openTab("one");
  expect([two.text(), two.sending()]).toEqual(["First\n\nSecond", []]);
  expect(two.unsavedTexts(two.scope.key).map(({ text }) => text)).toEqual(["First\n\nSecond"]);
  await two.send();
  const again = await request(1);
  expect(again.key).not.toBe(key);
  expect(again.body).toBe("First\n\nSecond");
});

test("puts an old comment back once only while the storage takes nothing", async () => {
  const one = await openTab("one");
  await one.send("First");
  await request(0);
  await closeTabs();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6.5 * 24 * 60 * 60 * 1000 });
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  const two = await openTab("two");
  await act(async () => {
    for (let look = 0; look < 5; look += 1) two.takeAbandoned(two.scope.key);
  });
  expect(two.text()).toBe("First");
  full.mockRestore();
  await act(async () => void two.takeAbandoned(two.scope.key));
  expect(two.text()).toBe("First");
  expect(storedDrafts().filter((key) => key.includes(":sending:"))).toEqual([]);
  expect(two.readDraft(two.commentKey(two.scope.key, "t1"))).toBe("First");
});

test("hears how it went when it takes a comment back from a tab that was closed", async () => {
  for (const how of ["saved", "refused"] as const) {
    const before = requests.length;
    const one = await openTab("one");
    await one.send("Back and forth");
    const first = await request(before);
    changeStored((record) => {
      record.picked.tab = "closed";
    });
    await first.answer("refused");
    await until(() => expect(one.sending()).toEqual([]));
    const key = one.commentKey(one.scope.key, "t1");
    const name = storedDrafts().find((item) => item.includes(":sending:")) ?? "";
    const id = name.split(":sending:")[1] ?? "";
    let settled: boolean | null = null;
    void one.settledElsewhere(key, id).then((isSaved) => {
      settled = isSaved;
    });
    await act(async () => void one.takeAbandoned(one.scope.key, Date.now() + one.ABANDONED_MS + 1));
    expect([one.sending(), settled]).toEqual([["Back and forth"], null]);
    await act(async () => {
      if (how === "saved") one.commentSent(key, id, "c1");
      else one.commentFailed(key, id);
    });
    expect([settled, one.text()]).toEqual(how === "saved" ? [true, ""] : [false, "Back and forth"]);
    await closeTabs();
    localStorage.clear();
  }
});

test("gives a returned comment a new key once the server may have forgotten the old one", async () => {
  const tab = await openTab();
  await tab.send("First");
  const first = await request(0);
  await first.answer("refused");
  await until(() => expect(tab.text()).toBe("First"));
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6.5 * 24 * 60 * 60 * 1000 });
  await tab.send();
  expect((await request(1)).key).not.toBe(first.key);
});

test("leaves a comment to the tab that took it over, whatever this one hears", async () => {
  for (const how of ["saved", "refused"] as const) {
    const before = requests.length;
    const one = await openTab("one");
    await one.send(`${how} by two`);
    const first = await request(before);
    changeStored((record) => {
      record.savedAt -= 60_000;
    });
    const two = await openTab("two");
    const second = await request(before + 1);
    expect(second.key).toBe(first.key);
    await first.answer("refused");
    await until(() => expect(one.sending()).toEqual([]));
    expect([one.text(), two.sending()]).toEqual(["", [`${how} by two`]]);
    const name = Object.keys(localStorage).find((key) => key.includes(":sending:")) ?? "";
    const settled = one.settledElsewhere(
      one.commentKey(one.scope.key, "t1"),
      name.split(":sending:")[1] ?? "",
    );
    await second.answer(how);
    await until(() => expect(two.sending()).toEqual([]));
    await tellTabs(one.commentKey(one.scope.key, "t1"));
    await tellTabs(name.slice("taskboard-draft:".length));
    expect(await settled).toBe(how === "saved");
    const text = how === "saved" ? "" : "refused by two";
    expect([one.text(), two.text()]).toEqual([text, text]);
    await closeTabs();
    localStorage.clear();
  }
});

test("hides a comment on its way once History has it, and only that one", async () => {
  const { notArrived } = await openTab();
  const sending = ["1", "2"].map((id) => ({ id, text: "Yes", key: id }));
  const before = new Map(sending.map(({ id }) => [id, new Set(["older"])]));
  const comment = (id: string, fields = {}) => ({
    id,
    body: "Yes",
    authorUserId: "alex",
    authorLabel: null,
    ...fields,
  });
  const left = (...comments: ReturnType<typeof comment>[]) =>
    notArrived(sending, comments, "alex", new Set(["answered"]), before).map(({ key }) => key);
  expect(left()).toEqual(["1", "2"]);
  expect(left(comment("c1"))).toEqual(["2"]);
  expect(left(comment("c1"), comment("c2"))).toEqual([]);
  // The same words from before, or of a comment that has its answer.
  expect(left(comment("older"), comment("answered"))).toEqual(["1", "2"]);
  expect(left(comment("c1", { authorUserId: "blair" }))).toEqual(["1", "2"]);
  expect(left(comment("c1", { authorLabel: "token:Agent" }))).toEqual(["1", "2"]);
});
