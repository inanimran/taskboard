import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { url: string; answer: (status: number, body: unknown) => void };

let sent: Answer[];

beforeEach(() => {
  sent = [];
  vi.resetModules();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        new Promise<Response>((resolve) => {
          sent.push({
            url,
            answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })),
          });
        }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function load() {
  const scope = await import("./scope");
  const testing = await import("../testing");
  const { queryKeys } = await import("./keys");
  const queries = await import("./queries");
  const work = testing.workspaceOf("w1", { slug: "work" });
  const home = testing.workspaceOf("w2", { slug: "home" });
  testing.hearMe(testing.meOf("alex", [work, home]));
  return { ...scope, ...testing, ...queries, queryKeys, work, home };
}

const notFound = { error: { code: "not_found", message: "Workspace not found" } };

describe("two workspaces side by side", () => {
  it("sends every request to its own, and puts a late answer where it was asked for", async () => {
    const { openScope, boardsQuery, queryKeys } = await load();
    const work = openScope("user:alex", "w1");
    const loading = work.qc.fetchQuery(boardsQuery());
    await settle();

    // The person switches while the answer is on its way.
    const home = openScope("user:alex", "w2");
    const other = home.qc.fetchQuery(boardsQuery());
    await settle();
    expect(sent.map(({ url }) => url)).toEqual([
      "/api/v1/workspaces/w1/boards",
      "/api/v1/workspaces/w2/boards",
    ]);
    sent[1]?.answer(200, [{ id: "home-board" }]);
    sent[0]?.answer(200, [{ id: "work-board" }]);
    await Promise.all([loading, other]);
    expect(work.qc.getQueryData(queryKeys.boards())).toEqual([{ id: "work-board" }]);
    expect(home.qc.getQueryData(queryKeys.boards())).toEqual([{ id: "home-board" }]);
  });

  it("keeps one scope per person and workspace while it is open", async () => {
    const { openScope, scopeOf, openWorkspaceFor } = await load();
    const work = openScope("user:alex", "w1");
    expect(openScope("user:alex", "w1")).toBe(work);
    expect(scopeOf(work.qc)).toBe(work);
    expect(openWorkspaceFor("blair")).not.toBe(work);
  });
});

describe("a workspace somebody loses", () => {
  it("says so once, sends nothing more, and shows no error for what was on its way", async () => {
    const { openScope, onScopeLost, hearMe, meOf, home } = await load();
    const work = openScope("user:alex", "w1");
    const lost = vi.fn();
    onScopeLost(lost);
    const outcome = vi.fn();
    void work.api.tasks.update("t1", { title: "New" }).then(outcome, outcome);
    await settle();
    expect(sent).toHaveLength(1);

    hearMe(meOf("alex", [home]));
    hearMe(meOf("alex", [home]));
    sent[0]?.answer(404, notFound);
    void work.api.tasks.update("t1", { title: "Newer" }).then(outcome, outcome);
    await settle();
    expect(lost.mock.calls).toEqual([[work]]);
    expect(work.lost).toBe(true);
    expect(sent).toHaveLength(1);
    expect(outcome).not.toHaveBeenCalled();
  });

  it("is noticed from an answer that refuses the whole workspace", async () => {
    const { openScope, meOf, work: workspace, home } = await load();
    const work = openScope("user:alex", "w1");
    const outcome = vi.fn();
    void work.api.boards.list().then(outcome, outcome);
    await settle();
    sent[0]?.answer(409, { error: { code: "workspace_archived", message: "This workspace is archived" } });
    await settle();
    expect(sent[1]?.url).toBe("/api/v1/auth/me");
    sent[1]?.answer(200, meOf("alex", [{ ...workspace, archivedAt: "2026-02-01T00:00:00.000Z" }, home]));
    await settle();
    expect(work.lost).toBe(true);
    expect(outcome).not.toHaveBeenCalled();
  });

  it("is still there when only something in it is missing", async () => {
    const { openScope } = await load();
    const work = openScope("user:alex", "w1");
    const failed = vi.fn();
    void work.api.tasks.get("t1").catch(failed);
    await settle();
    sent[0]?.answer(404, { error: { code: "not_found", message: "Task not found" } });
    await settle();
    expect(failed).toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(work.lost).toBe(false);
  });

  it("starts with nothing from before when the person gets back in", async () => {
    const { openScope, hearMe, meOf, work: workspace, home } = await load();
    const before = openScope("user:alex", "w1");
    before.qc.setQueryData(["boards"], [{ id: "old" }]);
    hearMe(meOf("alex", [home]));
    hearMe(meOf("alex", [workspace, home]));
    const after = openScope("user:alex", "w1");
    expect(after).not.toBe(before);
    expect(after.qc.getQueryData(["boards"])).toBeUndefined();
    expect(after.key).toBe(before.key);
  });
});

describe("the workspaces that are open", () => {
  /** Two of them, each with data and a write on its way. */
  async function open() {
    const loaded = await load();
    const scopes = ["w1", "w2"].map((id) => loaded.openScope("user:alex", id));
    for (const { qc, api } of scopes) {
      qc.setQueryData(["boards"], [{ id: "secret" }]);
      const write = qc.getMutationCache().build(qc, {
        mutationFn: () => api.tasks.update("t1", { title: "New" }),
      });
      void write.execute(undefined).catch(() => undefined);
    }
    await settle();
    const left = () =>
      scopes.map(({ qc }) => [qc.getQueryCache().getAll().length, qc.getMutationCache().getAll().length]);
    expect(left()).toEqual([
      [1, 1],
      [1, 1],
    ]);
    return { ...loaded, left };
  }

  it("are emptied and closed when the person signs out", async () => {
    const { left, openScopes } = await open();
    const { signOutLocally } = await import("./client");
    signOutLocally(true);
    expect(left()).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(openScopes()).toEqual([]);
  });

  it("show nothing after the session expired, but still finish what the same person was saving", async () => {
    const { left, openScopes } = await open();
    const { signOutLocally } = await import("./client");
    signOutLocally();
    expect(left()).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(openScopes()).toHaveLength(2);
  });

  it("are emptied and closed when somebody else signs in", async () => {
    const { left, openScopes, hearMe, meOf, work } = await open();
    hearMe(meOf("blair", [work]));
    expect(left()).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(openScopes()).toEqual([]);
  });
});

it("gives the viewer the role of the workspace asked about, never the one on the server", async () => {
  const { openScope, viewerIn, hearMe, meOf, workspaceOf } = await load();
  hearMe(meOf("alex", [workspaceOf("w1", { role: "admin" }), workspaceOf("w2")], { serverRole: "owner" }));
  expect(viewerIn(openScope("user:alex", "w1").qc)?.role).toBe("admin");
  expect(viewerIn(openScope("user:alex", "w2").qc)?.role).toBe("member");
});
