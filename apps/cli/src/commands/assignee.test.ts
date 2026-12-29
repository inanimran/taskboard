import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as add from "./add";
import * as edit from "./edit";
import * as ls from "./ls";
import * as show from "./show";
import * as users from "./users";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const publicUsers = [
  { id: "u0", username: "alex", disabled: false },
  { id: "u1", username: "alice", disabled: false },
  { id: "u2", username: "bob", disabled: true },
];

const task = (fields: Record<string, unknown> = {}) => ({
  id: "t1",
  identifier: "WEB-1",
  boardId: "b1",
  stageId: null,
  title: "Task",
  status: "open",
  priority: "none",
  dueAt: null,
  labels: [],
  mentions: [],
  dependsOn: [],
  requiredBy: [],
  properties: {},
  progress: { done: 0, total: 0 },
  assigneeId: null,
  assignee: null,
  assignedAt: null,
  assignedBy: null,
  assignmentSeenAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...fields,
});

describe("CLI assignee commands", () => {
  let dir: string;
  const oldXdg = process.env.XDG_CONFIG_HOME;
  const oldUrl = process.env.TASKBOARD_URL;
  const oldToken = process.env.TASKBOARD_TOKEN;
  const originalFetch = globalThis.fetch;
  let out: string[];
  let requests: Array<{ method: string; url: string; body?: unknown }>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
    process.env.XDG_CONFIG_HOME = dir;
    process.env.TASKBOARD_URL = "http://tasks.example:4820";
    process.env.TASKBOARD_TOKEN = "test-token";
    out = [];
    requests = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      out.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldXdg;
    if (oldUrl === undefined) delete process.env.TASKBOARD_URL;
    else process.env.TASKBOARD_URL = oldUrl;
    if (oldToken === undefined) delete process.env.TASKBOARD_TOKEN;
    else process.env.TASKBOARD_TOKEN = oldToken;
    rmSync(dir, { recursive: true, force: true });
  });

  function mockFetch(extra?: (url: URL, method: string, body: unknown) => Response | undefined) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      const parsed = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ method, url, body: parsed });
      const custom = extra?.(new URL(url), method, parsed);
      if (custom) return custom;
      if (url.endsWith("/api/v1/workspaces/_self/members") && method === "GET")
        return jsonResponse(publicUsers);
      if (url.endsWith("/api/v1/auth/me")) {
        return jsonResponse({
          user: null,
          token: { id: "tk", name: "agent", prefix: "tb_x", userId: "u0" },
        });
      }
      if (url.endsWith("/api/v1/workspaces/_self/boards") && method === "GET") {
        return jsonResponse([
          {
            id: "b1",
            key: "WEB",
            name: "Website",
            isDefault: true,
            starred: false,
            description: null,
            position: 0,
            archivedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ]);
      }
      if (url.endsWith("/api/v1/settings")) {
        return jsonResponse({ timezone: "UTC", timeFormat: "24h" });
      }
      if (url.includes("/api/v1/workspaces/_self/boards/b1/stages")) return jsonResponse([]);
      if (url.includes("/api/v1/workspaces/_self/boards/b1/properties")) return jsonResponse([]);
      if (url.endsWith("/api/v1/workspaces/_self/boards/b1/labels") && method === "GET")
        return jsonResponse([]);
      if (url.endsWith("/api/v1/workspaces/_self/tasks") && method === "POST") {
        return jsonResponse(task({ id: "new", identifier: "WEB-2" }), 201);
      }
      if (url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1") && method === "GET") {
        return jsonResponse(
          task({
            title: "Task",
            assigneeId: "u1",
            assignee: { id: "u1", username: "alice", disabled: false },
          }),
        );
      }
      if (url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1") && method === "PATCH")
        return jsonResponse(task());
      if (url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1/comments?limit=5&offset=0")) {
        return jsonResponse({ comments: [], total: 0 });
      }
      if (url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1/tree")) {
        return jsonResponse([
          {
            ...task({
              id: "sub",
              identifier: "WEB-2",
              title: "Child",
              assigneeId: "u2",
              assignee: { id: "u2", username: "bob", disabled: true },
            }),
            subtasks: [],
          },
        ]);
      }
      if (url.includes("/api/v1/workspaces/_self/tasks?") && method === "GET") {
        return jsonResponse({
          tasks: [
            task({
              id: "t1",
              identifier: "WEB-1",
              title: "Task",
              assigneeId: "u1",
              assignee: { id: "u1", username: "alice", disabled: false },
            }),
          ],
          total: 1,
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as typeof fetch;
  }

  it("adds a task assigned by username or me", async () => {
    mockFetch();
    await add.run(["Ship it", "--assignee", "alice"]);
    const create = requests.find(
      (item) => item.method === "POST" && item.url.endsWith("/api/v1/workspaces/_self/tasks"),
    );
    expect(create?.body).toMatchObject({ title: "Ship it", assigneeId: "u1" });
    requests = [];
    await add.run(["Mine", "--assignee", "me"]);
    const self = requests.find(
      (item) => item.method === "POST" && item.url.endsWith("/api/v1/workspaces/_self/tasks"),
    );
    expect(self?.body).toMatchObject({ title: "Mine", assigneeId: "u0" });
  });

  it("treats none and unassigned the same in add, edit and ls", async () => {
    mockFetch();
    await add.run(["Open one", "--assignee", "none"]);
    let create = requests.find(
      (item) => item.method === "POST" && item.url.endsWith("/api/v1/workspaces/_self/tasks"),
    );
    expect(create?.body).not.toHaveProperty("assigneeId");
    requests = [];
    await add.run(["Open two", "--assignee", "unassigned"]);
    create = requests.find(
      (item) => item.method === "POST" && item.url.endsWith("/api/v1/workspaces/_self/tasks"),
    );
    expect(create?.body).not.toHaveProperty("assigneeId");

    requests = [];
    await edit.run(["WEB-1", "--assignee", "none"]);
    let patch = requests.find(
      (item) => item.method === "PATCH" && item.url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1"),
    );
    expect(patch?.body).toEqual({ assigneeId: null });
    requests = [];
    await edit.run(["WEB-1", "--assignee", "unassigned"]);
    patch = requests.find(
      (item) => item.method === "PATCH" && item.url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1"),
    );
    expect(patch?.body).toEqual({ assigneeId: null });

    out = [];
    requests = [];
    await ls.run(["--assignee", "none"]);
    const list = requests.find(
      (item) => item.method === "GET" && item.url.includes("/api/v1/workspaces/_self/tasks?"),
    );
    expect(new URL(list?.url ?? "").searchParams.get("assigneeId")).toBe("unassigned");
  });

  it("edits assignee to a person or none", async () => {
    mockFetch();
    await edit.run(["WEB-1", "--assignee", "@alice"]);
    let patch = requests.find(
      (item) => item.method === "PATCH" && item.url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1"),
    );
    expect(patch?.body).toEqual({ assigneeId: "u1" });
    requests = [];
    await edit.run(["WEB-1", "--assignee", "none"]);
    patch = requests.find(
      (item) => item.method === "PATCH" && item.url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1"),
    );
    expect(patch?.body).toEqual({ assigneeId: null });
  });

  it("lists by assignee, including a turned-off person, and shows the ASSIGNEE column only when asked or assigned", async () => {
    mockFetch();
    await ls.run(["--assignee", "unassigned"]);
    let list = requests.find(
      (item) => item.method === "GET" && item.url.includes("/api/v1/workspaces/_self/tasks?"),
    );
    expect(new URL(list?.url ?? "").searchParams.get("assigneeId")).toBe("unassigned");
    expect(out.join("")).toContain("ASSIGNEE");

    out = [];
    requests = [];
    await ls.run(["--assignee", "bob"]);
    list = requests.find(
      (item) => item.method === "GET" && item.url.includes("/api/v1/workspaces/_self/tasks?"),
    );
    expect(new URL(list?.url ?? "").searchParams.get("assigneeId")).toBe("u2");
    expect(out.join("")).toContain("ASSIGNEE");

    out = [];
    mockFetch((url, method) => {
      if (url.pathname === "/api/v1/workspaces/_self/tasks" && method === "GET") {
        return jsonResponse({ tasks: [task()], total: 1 });
      }
      return undefined;
    });
    await ls.run([]);
    expect(out.join("")).not.toContain("ASSIGNEE");
  });

  it("shows the assignee on a task and on subtasks", async () => {
    mockFetch();
    await show.run(["WEB-1"]);
    const text = out.join("");
    expect(text).toMatch(/Assignee\s+alice/);
    expect(text).toContain("@bob");
  });

  it("lists active users, and all with --all or raw JSON", async () => {
    mockFetch();
    await users.run([]);
    const text = out.join("");
    expect(text).toContain("alex");
    expect(text).toContain("alice");
    expect(text).not.toContain("bob");

    out = [];
    await users.run(["--all"]);
    expect(out.join("")).toContain("bob");

    out = [];
    await users.run(["--json"]);
    const parsed = JSON.parse(out.join("")) as unknown[];
    expect(parsed).toHaveLength(2);
  });

  it("reports a turned-off person with the active choices", async () => {
    mockFetch();
    await expect(edit.run(["WEB-1", "--assignee", "bob"])).rejects.toThrow(/turned off.*alex, alice/);
  });
});
