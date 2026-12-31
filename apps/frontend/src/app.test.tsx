// @vitest-environment happy-dom
import type { Workspace } from "@taskboard/client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { Me } from "./api/me";
import { meOf, workspaceOf } from "./testing";
import { realSetTimeout, step, stopTest, TEST_MS, test, until } from "./testingSteps";

/**
 * The whole web app on a server that only knows who is signed in. Nothing here waits for a fixed time: the
 * tests also run on slow machines, next to others.
 */

type Call = { method: string; path: string; status: number };

let calls: Call[];
/** Who is signed in; null for nobody. */
let session: Me | null;
let onLogin: Me | null;
/** What becomes of new tasks: refused by a broken connection, or never answered. */
let adding: "fails" | "hangs" | "is lost" | "works";
/** The tasks of the server, and which request each key was used for. */
let tasks: (Record<string, unknown> & { id: string; title: string })[];
let usedKeys: Map<string, { request: string; id: string }>;
let added: { title: string; dueAt?: string; key: string | null }[];
/** The boards the server lists, and the bodies of the boards created in this test. */
let boards: unknown[];
let boardCreates: Record<string, unknown>[];
/** The stages the workspace gives new boards. */
let defaultStages: { name: string; color: string | null }[];
let root: Root | undefined;
let closeStreams: () => void;
/** Requests the server has not answered yet. */
let unanswered: number;
/** Undoes what the page that is open left outside of its document. */
let closePage: () => void;

/** Waits until the page has nothing more to do: every request is answered and nothing changes any more. */
async function quiet(): Promise<void> {
  let [same, seen] = [0, ""];
  await until(() => {
    const now = `${unanswered} ${calls.length} ${window.location.href} ${document.body.innerHTML}`;
    same = now === seen && unanswered === 0 ? same + 1 : 0;
    seen = now;
    expect(same).toBeGreaterThanOrEqual(5);
  });
}

function answer(method: string, path: string): [number, unknown] {
  if (path === "/auth/login") {
    session = onLogin;
    return [200, session];
  }
  if (path === "/auth/setup") return [200, { needed: false }];
  if (path === "/auth/link") {
    return [
      200,
      { kind: "invite", workspaceId: "w9", workspaceName: "Garden", role: "member", archived: false },
    ];
  }
  if (!session) return [401, { error: { code: "unauthorized", message: "Not signed in" } }];
  if (path === "/auth/me") return [200, session];
  if (path === "/auth/logout") {
    session = null;
    closeStreams();
    return [204, null];
  }
  if (/\/(invites|tokens\?all=true)$/.test(path))
    return [403, { error: { code: "forbidden", message: "No" } }];
  if (path.endsWith("/settings"))
    return [
      200,
      {
        personal: { timezone: "UTC", timeFormat: "24h" },
        shared: { timezone: "UTC", defaultStages },
        workspace: {},
      },
    ];
  if (path.includes("/home")) {
    const groups = ["overdue", "today", "upcoming", "noDate", "doneToday", "assignedToYou"];
    return [
      200,
      {
        ...Object.fromEntries(groups.map((key) => [key, []])),
        counts: Object.fromEntries(groups.map((key) => [key, 0])),
        reminders: [],
        needsYou: [],
      },
    ];
  }
  if (/\/tasks(\?|$)/.test(path)) return [200, { tasks: [], total: 0 }];
  if (path.endsWith("/boards")) return [200, boards];
  return method === "GET" ? [200, []] : [200, {}];
}

/** A create as the server handles it: a key belongs to one request, and gives its answer again. */
function createTask(key: string, request: string): Response {
  const used = usedKeys.get(key);
  if (used && used.request !== request) {
    const error = { code: "idempotency_conflict", message: "Idempotency-Key was already used" };
    return Response.json({ error }, { status: 409 });
  }
  const { title, boardId } = JSON.parse(request);
  const id = used?.id ?? `t${tasks.length + 1}`;
  if (!used) {
    usedKeys.set(key, { request, id });
    const none = { stageId: null, dueAt: null, assigneeId: null, labels: [], dependsOn: [], requiredBy: [] };
    const task = { ...none, id, title, boardId, identifier: `WEB-${tasks.length + 1}`, status: "open" };
    tasks.push({ ...task, priority: "none", progress: { done: 0, total: 0 }, openDependencies: 0 });
  }
  return Response.json(tasks.find((task) => task.id === id));
}

/** The modules of the app, a new copy after `vi.resetModules`, as after loading the page. */
async function loadApp() {
  return {
    ...(await import("./api/client")),
    ...(await import("./api/queries")),
    ...(await import("./lib/places")),
    ...(await import("./lib/signedOutTexts")),
    ...(await import("./router")),
    ...(await import("./lib/theme")),
    ...(await import("./lib/hotkeys")),
    ...(await import("./ui")),
    ...(await import("@tanstack/react-query")),
    ...(await import("@tanstack/react-router")),
  };
}

// Reading and compiling all of it takes a second, or many next to other tests. After that a copy is quick.
beforeAll(async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const { router } = await loadApp();
  const pages = Object.values(router.routesById).map(({ options }) => options.component as Preloadable);
  await Promise.all(pages.map((page) => page?.preload?.()));
  router.history.destroy();
}, 180_000);
type Preloadable = { preload?: () => Promise<unknown> } | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Copies of the app from before would hear this one as another tab.
  vi.stubGlobal("BroadcastChannel", undefined);
  calls = [];
  unanswered = 0;
  closePage = () => {};
  onLogin = null;
  adding = "fails";
  added = [];
  tasks = [];
  usedKeys = new Map();
  boards = [{ id: "b1", key: "WEB", name: "Website", isDefault: true, position: 1, openTasks: 0 }];
  boardCreates = [];
  defaultStages = [
    { name: "Backlog", color: null },
    { name: "Doing", color: null },
    { name: "Done", color: null },
  ];
  const streams = new Set<ReadableStreamDefaultController>();
  closeStreams = () => {
    for (const stream of streams) stream.close();
    streams.clear();
  };
  Object.defineProperty(document, "fonts", { value: { load: async () => [] }, configurable: true });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = String(url).replace("/api/v1", "");
    const method = init.method ?? "GET";
    if (path.endsWith("/events") && session) {
      calls.push({ method, path, status: 200 });
      const body = new ReadableStream({ start: (stream) => void streams.add(stream) });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    if (method === "POST" && path.endsWith("/tasks")) {
      const { title, dueAt } = JSON.parse(String(init.body));
      added.push({ title, dueAt, key: new Headers(init.headers).get("Idempotency-Key") });
      if (adding === "hangs") return await new Promise<Response>(() => {});
      if (adding === "fails") throw new TypeError("Failed to fetch");
      const answered = createTask(
        String(new Headers(init.headers).get("Idempotency-Key")),
        String(init.body),
      );
      // It arrived, but nobody hears of it.
      if (adding === "is lost") throw new TypeError("Failed to fetch");
      return answered;
    }
    if (method === "POST" && path.endsWith("/boards")) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      boardCreates.push(body);
      calls.push({ method, path, status: 201 });
      unanswered += 1;
      await new Promise((resolve) => realSetTimeout(resolve, 0));
      unanswered -= 1;
      return new Response(
        JSON.stringify({ id: "b2", key: "NEW", name: String(body.name ?? ""), stages: [] }),
        { status: 201 },
      );
    }
    const patched = method === "PATCH" ? tasks.find(({ id }) => path.endsWith(`/tasks/${id}`)) : undefined;
    if (patched) {
      const { expected = {}, ...patch } = JSON.parse(String(init.body));
      const isStale = Object.keys(expected).some((field) => patched[field] !== expected[field]);
      const error = {
        code: "stale_write",
        message: "The task was changed since",
        details: { task: patched },
      };
      if (isStale) return Response.json({ error }, { status: 409 });
      return Response.json(Object.assign(patched, patch));
    }
    const [status, body] = answer(method, path);
    calls.push({ method, path, status });
    unanswered += 1;
    // As from a real server, the answer never comes at once.
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    unanswered -= 1;
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
});

afterEach(async () => {
  await stopTest();
  await leavePage();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
}, TEST_MS);

/** Takes the page down with all that would go on without it: its stream, timers and listeners. */
async function leavePage(): Promise<void> {
  await act(async () => root?.unmount());
  root = undefined;
  closePage();
  closePage = () => {};
  closeStreams();
  document.body.innerHTML = "";
  vi.resetModules();
}

/** Notes what is listened to on the window and the document, to end it with the page. */
function trackListeners(): () => void {
  const undo: (() => void)[] = [];
  for (const target of [window, document]) {
    const spy = vi.spyOn(target, "addEventListener");
    undo.push(() => {
      const added = [...spy.mock.calls];
      spy.mockRestore();
      for (const [type, listener, options] of added) target.removeEventListener(type, listener, options);
    });
  }
  return () => {
    for (const run of undo) run();
  };
}

/** Loads the page as `main.tsx` does: the session and the route first, then everything at once. */
async function open(path: string) {
  step();
  await leavePage();
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(
    `http://localhost${path}`,
  );
  const stopListening = trackListeners();
  closePage = stopListening;
  const app = await loadApp();
  const { queryClient, router, RouterProvider } = app;
  const { ThemeProvider, HotkeyProvider, ToastProvider, TooltipProvider, QueryClientProvider } = app;
  closePage = () => {
    stopListening();
    router.history.destroy();
    queryClient.clear();
  };
  app.setUnauthorizedHandler(() => {
    if (window.location.pathname === "/login" || window.location.pathname === "/link") return;
    void router.navigate({ to: "/login", search: { next: app.nextFromHere() }, replace: true });
  });
  step();
  await act(async () => {
    await Promise.all([queryClient.prefetchQuery(app.meQuery), router.load()]);
  });
  step();
  await act(async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    root.render(
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <TooltipProvider>
              <HotkeyProvider>
                <RouterProvider router={router} />
              </HotkeyProvider>
            </TooltipProvider>
          </ToastProvider>
        </QueryClientProvider>
      </ThemeProvider>,
    );
  });
  await quiet();
  return app;
}

/** The session ends on the server. The page notices as its live events come back, without the second it waits. */
async function endSession() {
  vi.stubGlobal("setTimeout", (run: () => void, ms?: number) => realSetTimeout(run, ms === 1000 ? 0 : ms));
  session = null;
  closeStreams();
  await until(() => expect(window.location.pathname).toBe("/login"));
  vi.stubGlobal("setTimeout", realSetTimeout);
  await until(() => expect(document.querySelector("#login-username")).not.toBeNull());
  await quiet();
}

const refused = () => calls.filter(({ status }) => status === 401 || status === 403).map(({ path }) => path);
const text = () => document.body.textContent ?? "";

async function type(selector: string, value: string) {
  const find = () => document.querySelector<HTMLInputElement>(selector);
  await until(() => expect(find(), `${selector} in ${text()}`).not.toBeNull());
  const field = find() as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const click = async (name: RegExp) => {
  const find = () =>
    [...document.querySelectorAll("button")].find((item) =>
      name.test(item.getAttribute("aria-label") ?? item.textContent ?? ""),
    );
  await until(() => expect(find(), `${name} in ${text()}`).toBeDefined());
  await act(async () => find()?.click());
  await quiet();
};

const at = (path: string) => until(() => expect(window.location.pathname).toBe(path));
const dialog = () => document.querySelector("[role=dialog]");
const quickAdd = "[aria-label='Quick add task']";
const quickAddText = () => document.querySelector<HTMLInputElement>(quickAdd)?.value;

async function signInAs(username: string) {
  onLogin = signedIn(username);
  await type("#login-username", username);
  await type("#login-password", "long password");
  await click(/^Sign in$/);
  await until(() => expect(quickAddText()).toBeDefined());
  await quiet();
}

const work = workspaceOf("w1", { slug: "work", name: "Work" });
const signedIn = (id = "alex", workspaces: Workspace[] = [work]) => meOf(id, workspaces);

test("sends nothing that is refused when somebody signs out", async () => {
  session = signedIn();
  await open("/work/settings/account");
  expect(refused()).toEqual([]);
  await click(/^Sign out/);
  await at("/login");
  await quiet();
  expect(refused()).toEqual([]);
  expect(text()).not.toContain("You were signed out");
});

test("asks for nothing more once the session has ended elsewhere, and says so on the sign-in page", async () => {
  session = signedIn();
  await open("/work/settings/account");
  await endSession();
  expect(window.location.search).toContain("settings");
  // Whatever noticed it, and the question who is signed in. Nothing after that.
  expect(refused().length).toBeLessThanOrEqual(2);
  expect(text()).toContain("You were signed out. Sign in again to go on.");
  expect(dialog()).toBeNull();
});

test("shows unsaved text on the sign-in page, also after a reload, and gives it back to the same person", async () => {
  session = signedIn();
  await open("/work");
  await type(quickAdd, "Call the printer");
  await endSession();
  expect(text()).toContain("Call the printer");
  await open(window.location.pathname + window.location.search);
  await until(() => expect(dialog()?.textContent).toContain("Call the printer"));
  await click(/^Go to sign in/);
  expect(dialog()).toBeNull();
  await signInAs("alex");
  expect(quickAddText()).toBe("Call the printer");
});

test("shows nothing of it to the next person", async () => {
  session = signedIn();
  await open("/work");
  await type(quickAdd, "Call the printer");
  await endSession();
  await click(/^Go to sign in/);
  await signInAs("blair");
  expect(quickAddText()).toBe("");
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("printer");
});

for (const page of ["members", "general", "server/accounts", "server/workspaces"]) {
  test(`asks for nothing a member may not see when they open settings/${page} directly`, async () => {
    session = signedIn();
    await open(`/work/settings/${page}`);
    await at("/work/settings/account");
    await quiet();
    expect(refused()).toEqual([]);
    expect(calls.filter(({ path }) => path.startsWith("/server"))).toEqual([]);
  });
}

test("asks once who is signed in for a link", async () => {
  session = null;
  await open("/link#some-token");
  await until(() => expect(text()).toContain("Join Garden"));
  expect(calls.filter(({ path }) => path === "/auth/me")).toHaveLength(1);
});

/** Enter in the quick add, and the request that follows it. */
async function enter() {
  const before = added.length;
  await act(async () => {
    const field = document.querySelector(quickAdd);
    field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await until(() => expect(added.length).toBeGreaterThan(before));
  await quiet();
}
const notAdded = () =>
  [...document.querySelectorAll("[aria-label='Not added'] li")].map(
    (item) => item.querySelector("span")?.textContent,
  );

test("keeps a new task from the moment it leaves the field, and is quiet about it while it is sent", async () => {
  session = signedIn();
  adding = "hangs";
  await open("/work");
  await type(quickAdd, "Alpha task");
  await enter();
  expect(quickAddText()).toBe("");
  expect(notAdded()).toEqual([]);
  await open("/work");
  expect(notAdded()).toEqual(["Not added: Alpha task"]);
});

test("keeps an edited one too, in place of the first and under the same key", async () => {
  session = signedIn();
  await open("/work");
  await type(quickAdd, "Alpha task");
  await enter();
  expect(notAdded()).toEqual(["Not added: Alpha task"]);

  await click(/^Edit$/);
  adding = "hangs";
  await type(quickAdd, "Alpha task edited Beta");
  await enter();
  expect(notAdded()).toEqual([]);
  await open("/work");
  expect(notAdded()).toEqual(["Not added: Alpha task edited Beta"]);
  expect(added.map(({ title }) => title)).toEqual(["Alpha task", "Alpha task edited Beta"]);
  expect(added[0]?.key).toBeTruthy();
  expect(added[1]?.key).toBe(added[0]?.key);
});

test("turns a date back into words with Backspace, and keeps that when the add fails and is edited", async () => {
  session = signedIn();
  await open("/work");
  await type(quickAdd, "Sing tomorrow");
  await until(() => expect(text()).toContain("Due Tomorrow"));
  await act(async () => {
    const field = document.querySelector<HTMLInputElement>(quickAdd);
    field?.setSelectionRange(field.value.length, field.value.length);
    const key = { key: "Backspace", bubbles: true, cancelable: true };
    // The browser deletes nothing.
    expect(field?.dispatchEvent(new KeyboardEvent("keydown", key))).toBe(false);
  });
  expect(quickAddText()).toBe("Sing tomorrow");
  expect(text()).toContain("“tomorrow” stays in the title");
  await enter();
  await click(/^Edit$/);
  expect(text()).not.toContain("Due Tomorrow");
  await enter();
  expect(added.map(({ title, dueAt }) => [title, dueAt])).toEqual(
    Array(2).fill(["Sing tomorrow", undefined]),
  );
  await click(/^Edit$/);
  await type(quickAdd, "Sing tomorro");
  await type(quickAdd, "Sing tomorrow");
  await until(() => expect(text()).toContain("Due Tomorrow"));
});

test("goes on under a new address without closing the field somebody types in", async () => {
  session = signedIn();
  const { queryClient } = await open("/work");
  await type(quickAdd, "Half a");
  const field = document.querySelector<HTMLInputElement>(quickAdd);
  await act(async () => field?.focus());
  session = signedIn("alex", [{ ...work, slug: "office" }]);
  await act(async () => void queryClient.setQueryData(["auth", "me"], session));
  await at("/office");
  await quiet();
  expect(document.querySelector(quickAdd)).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field?.value).toBe("Half a");
});

/** Adds "Alpha task", whose answer is lost, and edits it. */
async function editLostAdd() {
  session = signedIn();
  adding = "is lost";
  await open("/work");
  await type(quickAdd, "Alpha task");
  await enter();
  expect(notAdded()).toEqual(["Not added: Alpha task"]);
  await click(/^Edit$/);
  adding = "works";
  await type(quickAdd, "Alpha task edited Beta");
}

test("puts an edit into the task its first request had made, with Undo", async () => {
  await editLostAdd();
  await enter();
  await until(() => expect(tasks.map(({ title }) => title)).toEqual(["Alpha task edited Beta"]));
  expect(notAdded()).toEqual([]);
  expect(text()).toContain("Updated WEB-1");
  await click(/^Undo/);
  await until(() => expect(tasks.map(({ title }) => title)).toEqual(["Alpha task"]));
});

test("leaves that task alone when somebody changed it since, and keeps the edit with a way to open it", async () => {
  await editLostAdd();
  Object.assign(tasks[0] ?? {}, { title: "Renamed by an agent" });
  await enter();
  await until(() => expect(text()).toContain("WEB-1 was already added and has been changed since."));
  expect(notAdded()[0]).toContain("Not added: Alpha task edited Beta");
  expect(tasks.map(({ title }) => title)).toEqual(["Renamed by an agent"]);
  await click(/^Open WEB-1$/);
  await until(() => expect(window.location.search).toContain("WEB-1"));
});

test("shows no text on the sign-in page after signing out in another tab, but gives it back", async () => {
  session = signedIn();
  await open("/work/settings/keys");
  await type("[aria-label='New agent key name']", "Night shift");
  // What the other tab leaves for this one to find.
  localStorage.setItem("taskboard-signed-out", "user:alex");
  await endSession();
  expect(dialog()).toBeNull();
  expect(document.body.innerHTML).not.toContain("Night shift");
  expect(text()).toContain("You were signed out in another tab.");
  expect(text()).toContain("comes back when you sign in again");
  expect(JSON.stringify({ ...localStorage })).not.toMatch(/Night shift|left-behind/);

  onLogin = signedIn();
  await type("#login-username", "alex");
  await type("#login-password", "long password");
  await click(/^Sign in$/);
  await until(() => expect(dialog()?.textContent).toContain("Night shift"));
});

test("creates the first board with the workspace's default stages", async () => {
  session = signedIn();
  boards = [];
  defaultStages = [
    { name: "Ideas", color: null },
    { name: "Building", color: "#3b82d6" },
    { name: "Shipped", color: null },
  ];
  await open("/work");
  await until(() =>
    expect(text()).toContain("Its stages will be Ideas, Building, Shipped. You can rename them later."),
  );
  await type("#first-run-board-name", "Roadmap");
  await click(/^Create board$/);
  expect(boardCreates).toEqual([{ name: "Roadmap" }]);
});

test("moves focus to main from the skip link without changing the address", async () => {
  session = signedIn();
  await open("/work/settings/account");
  const link = [...document.querySelectorAll<HTMLElement>("a[href], button")].find(
    (item) => item.textContent?.trim() === "Skip to content",
  );
  expect(link).toBeDefined();
  const focusable = [
    ...document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]"),
  ].filter(
    (item) =>
      item.tabIndex >= 0 &&
      !item.hasAttribute("disabled") &&
      !item.closest("[inert]") &&
      item.getAttribute("aria-hidden") !== "true",
  );
  expect(focusable[0]).toBe(link);
  const main = document.querySelector("main") as HTMLElement;
  const before = window.location.href;
  expect(main.hasAttribute("tabindex")).toBe(false);
  main.scrollTop = 40;
  await act(async () => link?.click());
  expect(document.activeElement).toBe(main);
  expect(main.getAttribute("tabindex")).toBe("-1");
  expect(window.location.href).toBe(before);
  expect(main.scrollTop).toBe(40);
  await act(async () => main.blur());
  expect(main.hasAttribute("tabindex")).toBe(false);
});

test("does not carry out later what somebody did as the session was over, but still saves their text", async () => {
  session = signedIn();
  const { api, queryClient, holdRequests, refusedActions, sessionFetch } =
    await open("/work/settings/account");
  const { findScope } = await import("./api/scope");
  const scope = findScope("user:alex:w1");
  holdRequests();
  const refusals: string[] = [];
  for (const action of [
    api.workspace("w1").leave(),
    api.server.accounts.setPassword("u1", "new password"),
    scope?.api.tasks.delete("t1"),
    scope?.api.tokens.create({ name: "Key" }),
    ...["null", "1", '"title"', "[]", "{"].map((body) =>
      sessionFetch("/api/v1/workspaces/w1/tasks/t1", { method: "PATCH", body }),
    ),
  ]) {
    (action as Promise<unknown>).catch((error: Error) => refusals.push(error.message));
  }
  const saving = scope?.api.comments.update("c1", { body: "Typed" });
  await quiet();
  expect(refusals).toEqual(Array(9).fill("You were signed out, so this was not done."));
  expect(refusedActions()).toBe(9);
  const sent = () =>
    calls.filter(({ method }) => method !== "GET").map(({ method, path }) => `${method} ${path}`);
  expect(sent()).toEqual([]);
  // Whoever signs in again is the same person.
  await act(async () => void queryClient.setQueryData(["auth", "me"], { ...session }));
  await saving;
  await quiet();
  expect(sent()).toEqual(["PATCH /workspaces/w1/comments/c1"]);
  expect(refusedActions()).toBe(0);
});
