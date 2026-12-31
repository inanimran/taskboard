import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createTestFiles } from "@taskboard/core/testing";
import { describe, expect, it } from "vitest";
import type { createApp } from "../app";
import { addAccount, json, sessionInit, setupApp } from "../test-util";
import { handleMcpRequest } from "./server";

type App = Awaited<ReturnType<typeof createApp>>;

function appFetch(app: App): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    return app.request(`${url.pathname}${url.search}`, init);
  };
}

async function connect(app: App, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://taskboard.test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: appFetch(app),
  });
  const client = new Client({ name: "taskboard-test", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

async function createToken(app: App, cookie: string, name: string): Promise<string> {
  const res = await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name }));
  expect(res.status).toBe(201);
  return (await json<{ token: string }>(res)).token;
}

function toolText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result as { content?: unknown }).content;
  const block = Array.isArray(content)
    ? (content[0] as { type?: unknown; text?: unknown } | undefined)
    : undefined;
  if (block?.type !== "text" || typeof block.text !== "string") {
    throw new Error("expected a text tool result");
  }
  return block.text;
}

describe("mcp", () => {
  it("rejects requests without a bearer token (cookies are not accepted)", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const init = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.0" },
      },
    };
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const anonymous = await app.request("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify(init),
    });
    expect(anonymous.status).toBe(401);

    const withCookie = await app.request("/mcp", {
      method: "POST",
      headers: { ...headers, Cookie: cookie, "X-Taskboard": "1" },
      body: JSON.stringify(init),
    });
    expect(withCookie.status).toBe(401);
  });

  it("lists the taskboard tools", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "agent");
    const client = await connect(app, token);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(
        [
          "add_comment",
          "archive_board",
          "bulk_update_tasks",
          "calendar",
          "complete_task",
          "create_board",
          "create_label",
          "create_property",
          "create_stage",
          "create_task",
          "delete_attachment",
          "delete_board",
          "delete_comment",
          "delete_label",
          "delete_property",
          "delete_stage",
          "delete_task",
          "duplicate_task",
          "get_agent_prompt",
          "get_board",
          "get_file",
          "get_task",
          "home",
          "list_activity",
          "list_boards",
          "list_comments",
          "list_properties",
          "list_tasks",
          "list_trash",
          "list_users",
          "move_task",
          "move_task_to_day",
          "reopen_task",
          "reorder_stages",
          "restore_task",
          "restore_trash",
          "unarchive_board",
          "undo_batch",
          "update_board",
          "update_comment",
          "update_label",
          "update_property",
          "update_stage",
          "update_task",
          "upload_file",
        ].sort(),
      );
      expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("creates a task by board key, stage name and label name, then reads it by identifier", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const boardRes = await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(cookie, "POST", { name: "Website", key: "WEB" }),
    );
    const board = await json<{ id: string }>(boardRes);
    const labelRes = await app.request(
      `/api/v1/workspaces/main/boards/${board.id}/labels`,
      sessionInit(cookie, "POST", { name: "urgent" }),
    );
    expect(labelRes.status).toBe(201);

    const token = await createToken(app, cookie, "agent");
    const client = await connect(app, token);
    try {
      const created = await client.callTool({
        name: "create_task",
        arguments: { title: "Ship it", board: "WEB", stage: "Doing", labels: ["urgent"] },
      });
      expect(created.isError).toBeFalsy();
      const createdBody = JSON.parse(toolText(created)) as {
        task: { id: string; identifier: string; stage: string; labels: string[] };
      };
      expect(createdBody.task.identifier).toBe("WEB-1");
      expect(createdBody.task.stage).toBe("Doing");
      expect(createdBody.task.labels).toEqual(["urgent"]);

      const fetched = await client.callTool({
        name: "get_task",
        arguments: { task: "WEB-1" },
      });
      expect(fetched.isError).toBeFalsy();
      const fetchedBody = JSON.parse(toolText(fetched)) as {
        task: {
          id: string;
          identifier: string;
          stage: string;
          labels: string[];
          mentionedIn: unknown[];
          mentionedInTotal: number;
        };
        comments: unknown[];
        activity: unknown[];
      };
      expect(fetchedBody.task.id).toBe(createdBody.task.id);
      expect(fetchedBody.task.stage).toBe("Doing");
      expect(fetchedBody.task.labels).toEqual(["urgent"]);
      expect("mentionedIn" in fetchedBody.task).toBe(false);
      expect(fetchedBody.task.mentionedInTotal).toBe(0);
      expect("comments" in fetchedBody).toBe(false);
      expect(fetchedBody.activity.length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  it("creates labels and tasks through MCP and deletes a stage after moving its tasks", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "agent");
    const client = await connect(app, token);
    try {
      const boardRes = await client.callTool({
        name: "create_board",
        arguments: { name: "Website", key: "WEB" },
      });
      expect(boardRes.isError).toBeFalsy();

      const labelRes = await client.callTool({
        name: "create_label",
        arguments: { board: "WEB", name: "urgent" },
      });
      expect(labelRes.isError).toBeFalsy();
      expect((JSON.parse(toolText(labelRes)) as { label: { name: string } }).label.name).toBe("urgent");

      const missingLabel = await client.callTool({
        name: "create_task",
        arguments: { title: "Nope", board: "WEB", labels: ["missing"] },
      });
      expect(missingLabel.isError).toBe(true);
      expect(toolText(missingLabel)).toContain("create_label");

      const created = await client.callTool({
        name: "create_task",
        arguments: { title: "Ship it", board: "WEB", stage: "Doing", labels: ["urgent"] },
      });
      expect(created.isError).toBeFalsy();
      const task = (JSON.parse(toolText(created)) as { task: { identifier: string; labels: string[] } }).task;
      expect(task.identifier).toBe("WEB-1");
      expect(task.labels).toEqual(["urgent"]);

      const deleted = await client.callTool({
        name: "delete_stage",
        arguments: { stage: "Doing", move_to: "Backlog" },
      });
      expect(deleted.isError).toBeFalsy();
      const deletedBody = JSON.parse(toolText(deleted)) as { moved_tasks: number };
      expect(deletedBody.moved_tasks).toBe(1);

      const fetched = await client.callTool({ name: "get_task", arguments: { task: "WEB-1" } });
      expect(fetched.isError).toBeFalsy();
      expect((JSON.parse(toolText(fetched)) as { task: { stage: string } }).task.stage).toBe("Backlog");
    } finally {
      await client.close();
    }
  });

  it("gives a board created without stages the ones from the settings", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "agent");
    const defaultStages = [
      { name: "Todo", color: null },
      { name: "Shipped", color: "#3e9e5f" },
    ];
    const patched = await app.request(
      "/api/v1/workspaces/main/settings",
      sessionInit(cookie, "PATCH", { shared: { defaultStages } }),
    );
    expect(patched.status).toBe(200);
    const client = await connect(app, token);
    try {
      const created = await client.callTool({
        name: "create_board",
        arguments: { name: "Fresh", key: "FRS" },
      });
      expect(created.isError).toBeFalsy();
      const res = await app.request("/api/v1/workspaces/main/boards/FRS/stages", {
        headers: { Cookie: cookie },
      });
      expect(await json<object[]>(res)).toMatchObject(defaultStages);
    } finally {
      await client.close();
    }
  });

  it("renders custom property values for listed and fetched tasks", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "agent");
    const client = await connect(app, token);
    try {
      const boardRes = await client.callTool({
        name: "create_board",
        arguments: { name: "Props", key: "PRP" },
      });
      expect(boardRes.isError).toBeFalsy();
      for (const [name, type] of [
        ["Area", "select"],
        ["Summary", "text"],
      ] as const) {
        const propRes = await client.callTool({
          name: "create_property",
          arguments: {
            board: "PRP",
            name,
            type,
            ...(type === "select" ? { options: [{ name: "Backend" }] } : {}),
          },
        });
        expect(propRes.isError).toBeFalsy();
      }
      const created = await client.callTool({
        name: "create_task",
        arguments: {
          title: "With props",
          board: "PRP",
          properties: { Area: "Backend", Summary: "Hello" },
        },
      });
      expect(created.isError).toBeFalsy();
      const listed = await client.callTool({
        name: "list_tasks",
        arguments: { board: "PRP", limit: 10 },
      });
      expect(listed.isError).toBeFalsy();
      const listedTasks = (
        JSON.parse(toolText(listed)) as {
          tasks: { identifier: string; properties: Record<string, unknown> }[];
        }
      ).tasks;
      expect(listedTasks).toHaveLength(1);
      expect(listedTasks[0]?.properties).toEqual({ Area: "Backend", Summary: "Hello" });
      const fetched = await client.callTool({ name: "get_task", arguments: { task: "PRP-1" } });
      expect(fetched.isError).toBeFalsy();
      expect(
        (JSON.parse(toolText(fetched)) as { task: { properties: Record<string, unknown> } }).task.properties,
      ).toEqual({ Area: "Backend", Summary: "Hello" });
    } finally {
      await client.close();
    }
  });

  it("adds and removes labels through update_task, while labels still replaces them", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "labels-agent");
    const client = await connect(app, token);
    try {
      const board = await client.callTool({
        name: "create_board",
        arguments: { name: "Labels", key: "LBL" },
      });
      expect(board.isError).toBeFalsy();
      for (const name of ["one", "two", "three"]) {
        const made = await client.callTool({
          name: "create_label",
          arguments: { board: "LBL", name },
        });
        expect(made.isError).toBeFalsy();
      }
      const created = await client.callTool({
        name: "create_task",
        arguments: { title: "Ship", board: "LBL", labels: ["one"] },
      });
      expect(created.isError).toBeFalsy();
      const labelsOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
        (JSON.parse(toolText(result)) as { task: { labels: string[] } }).task.labels.slice().sort();

      const added = await client.callTool({
        name: "update_task",
        arguments: { task: "LBL-1", add_labels: ["two"] },
      });
      expect(added.isError).toBeFalsy();
      expect(labelsOf(added)).toEqual(["one", "two"]);

      const removed = await client.callTool({
        name: "update_task",
        arguments: { task: "LBL-1", remove_labels: ["one"] },
      });
      expect(removed.isError).toBeFalsy();
      expect(labelsOf(removed)).toEqual(["two"]);

      const replaced = await client.callTool({
        name: "update_task",
        arguments: { task: "LBL-1", labels: ["three"] },
      });
      expect(replaced.isError).toBeFalsy();
      expect(labelsOf(replaced)).toEqual(["three"]);

      const missing = await client.callTool({
        name: "update_task",
        arguments: { task: "LBL-1", add_labels: ["missing"] },
      });
      expect(missing.isError).toBe(true);
      expect(toolText(missing)).toContain("create_label");
    } finally {
      await client.close();
    }
  });

  it("refuses a notes update when expected_notes is stale and returns the current notes", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "notes-agent");
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Notes guard" }),
      ),
    );
    const task = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Guarded", notes: "Old", boardId: board.id }),
      ),
    );
    const client = await connect(app, token);
    try {
      const first = await client.callTool({
        name: "update_task",
        arguments: { task: task.identifier, notes: "Agent notes", expected_notes: "Old" },
      });
      expect(first.isError).toBeFalsy();

      const owner = await app.request(
        `/api/v1/workspaces/main/tasks/${task.id}`,
        sessionInit(cookie, "PATCH", { notes: "Owner paragraph" }),
      );
      expect(owner.status).toBe(200);

      const stale = await client.callTool({
        name: "update_task",
        arguments: { task: task.identifier, notes: "Agent overwrite", expected_notes: "Agent notes" },
      });
      expect(stale.isError).toBe(true);
      expect(toolText(stale)).toContain("Owner paragraph");
      const current = await json<{ notes: string | null }>(
        await app.request(`/api/v1/workspaces/main/tasks/${task.id}`, { headers: { Cookie: cookie } }),
      );
      expect(current.notes).toBe("Owner paragraph");

      const unguarded = await client.callTool({
        name: "update_task",
        arguments: { task: task.identifier, notes: "Unguarded" },
      });
      expect(unguarded.isError).toBeFalsy();
    } finally {
      await client.close();
    }
  });

  it("leaves empty fields out of a task result but keeps false and 0", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "compact");
    const client = await connect(app, token);
    try {
      const board = await client.callTool({ name: "create_board", arguments: { name: "Compact" } });
      expect(board.isError).toBeFalsy();
      const created = await client.callTool({ name: "create_task", arguments: { title: "Only" } });
      expect(created.isError).toBeFalsy();
      const identifier = (JSON.parse(toolText(created)) as { task: { identifier: string } }).task.identifier;
      const fetched = await client.callTool({ name: "get_task", arguments: { task: identifier } });
      expect(fetched.isError).toBeFalsy();
      const body = JSON.parse(toolText(fetched)) as {
        task: Record<string, unknown>;
        comments?: unknown;
        activity?: unknown;
      };
      for (const field of [
        "notes",
        "parent",
        "depends_on",
        "required_by",
        "labels",
        "mentions",
        "mentionedIn",
        "open_questions",
        "answers",
      ]) {
        expect(body.task[field], field).toBeUndefined();
      }
      expect(body.task.needs_you).toBe(false);
      expect(body.task.open_dependencies).toBe(0);
      expect(body.comments).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("returns today and timezone from home and list_boards", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const settings = await app.request(
      "/api/v1/settings",
      sessionInit(cookie, "PATCH", { timezone: "America/New_York" }),
    );
    expect(settings.status).toBe(200);
    const token = await createToken(app, cookie, "clock");
    const client = await connect(app, token);
    try {
      const home = await client.callTool({
        name: "home",
        arguments: { as_of: "2026-12-23T04:30:00.000Z" },
      });
      expect(home.isError).toBeFalsy();
      const homeBody = JSON.parse(toolText(home)) as { today: string; timezone: string };
      expect(homeBody.today).toBe("2026-12-22");
      expect(homeBody.timezone).toBe("America/New_York");

      const boards = await client.callTool({ name: "list_boards", arguments: {} });
      expect(boards.isError).toBeFalsy();
      const boardsBody = JSON.parse(toolText(boards)) as { today: string; timezone: string };
      expect(boardsBody.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(boardsBody.timezone).toBe("America/New_York");
    } finally {
      await client.close();
    }
  });

  it("does not offer starring or setting the default board through an API key", async () => {
    const { app, db, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    await addAccount(db, "blair", "blair password");
    const { cookie: blairCookie } = await login("blair", "blair password");
    const first = await json<{ id: string; key: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(ownerCookie, "POST", { name: "First", key: "FRS" }),
      ),
    );
    const second = await json<{ id: string; key: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(ownerCookie, "POST", { name: "Second", key: "SND" }),
      ),
    );
    const token = await createToken(app, ownerCookie, "owner-key");
    const client = await connect(app, token);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).not.toContain("set_default_board");
      const updateBoard = tools.find((tool) => tool.name === "update_board");
      expect(updateBoard?.inputSchema.properties).not.toHaveProperty("starred");
      const starred = await client.callTool({
        name: "update_board",
        arguments: { board: "SND", starred: true },
      });
      expect(starred.isError).toBe(true);
      const listed = await client.callTool({ name: "list_boards", arguments: {} });
      const boards = (JSON.parse(toolText(listed)) as { boards: Array<Record<string, unknown>> }).boards;
      expect(boards.map((board) => board.key)).toEqual(["FRS", "SND"]);
      expect(boards[0]).toMatchObject({ starred: false, is_default: true });
    } finally {
      await client.close();
    }
    const ownerBoards = await json<Array<{ id: string; starred: boolean; isDefault: boolean }>>(
      await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: ownerCookie } }),
    );
    expect(ownerBoards.map((board) => board.id)).toEqual([first.id, second.id]);
    expect(ownerBoards[0]).toMatchObject({ starred: false, isDefault: true });
    const blairBoards = await json<Array<{ id: string; starred: boolean; isDefault: boolean }>>(
      await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: blairCookie } }),
    );
    expect(blairBoards.map((board) => board.id)).toEqual([first.id, second.id]);
    expect(blairBoards[0]).toMatchObject({ starred: false, isDefault: true });
    expect(blairBoards[1]).toMatchObject({ starred: false, isDefault: false });
  });

  it("assigns by username, me and unassigned, lists users, and reports bad names", async () => {
    const { app, db, login } = await setupApp();
    const { cookie } = await login();
    const blair = await addAccount(db, "blair", "blair password");
    const token = await createToken(app, cookie, "assigner");
    const client = await connect(app, token);
    try {
      const listed = await client.callTool({ name: "list_users", arguments: {} });
      expect(listed.isError).toBeFalsy();
      const users = JSON.parse(toolText(listed)) as {
        owner: { id: string; username: string };
        users: { id: string; username: string; disabled: boolean }[];
      };
      expect(users.owner.username).toBe("alex");
      expect(users.users.map((user) => user.username).sort()).toEqual(["alex", "blair"]);
      expect(users.users.every((user) => user.disabled === false)).toBe(true);

      await client.callTool({ name: "create_board", arguments: { name: "People", key: "PPL" } });
      const forBlair = await client.callTool({
        name: "create_task",
        arguments: { title: "Blair's", board: "PPL", assignee: "blair" },
      });
      expect(forBlair.isError).toBeFalsy();
      const task = JSON.parse(toolText(forBlair)) as {
        task: { identifier: string; assignee: string };
      };
      expect(task.task.assignee).toBe("blair");

      const listByBlair = await client.callTool({
        name: "list_tasks",
        arguments: { board: "PPL", assignee: "blair" },
      });
      expect((JSON.parse(toolText(listByBlair)) as { tasks: { identifier: string }[] }).tasks).toHaveLength(
        1,
      );

      const forMe = await client.callTool({
        name: "create_task",
        arguments: { title: "Mine", board: "PPL", assignee: "me" },
      });
      expect((JSON.parse(toolText(forMe)) as { task: { assignee: string } }).task.assignee).toBe("alex");

      const unassigned = await client.callTool({
        name: "create_task",
        arguments: { title: "Nobody", board: "PPL", assignee: null },
      });
      const unassignedTask = JSON.parse(toolText(unassigned)) as {
        task: { identifier: string; assignee?: string };
      };
      expect(unassignedTask.task.assignee).toBeUndefined();
      const listUnassigned = await client.callTool({
        name: "list_tasks",
        arguments: { board: "PPL", assignee: "unassigned" },
      });
      expect(
        (JSON.parse(toolText(listUnassigned)) as { tasks: { identifier: string }[] }).tasks.map(
          (item) => item.identifier,
        ),
      ).toEqual([unassignedTask.task.identifier]);

      const updated = await client.callTool({
        name: "update_task",
        arguments: { task: unassignedTask.task.identifier, assignee: "@blair" },
      });
      expect((JSON.parse(toolText(updated)) as { task: { assignee: string } }).task.assignee).toBe("blair");
      const cleared = await client.callTool({
        name: "update_task",
        arguments: { task: unassignedTask.task.identifier, assignee: null },
      });
      expect(
        (JSON.parse(toolText(cleared)) as { task: { assignee?: string } }).task.assignee,
      ).toBeUndefined();

      const bulk = await client.callTool({
        name: "bulk_update_tasks",
        arguments: { tasks: [unassignedTask.task.identifier], assignee: "me" },
      });
      expect(bulk.isError).toBeFalsy();

      const calendar = await client.callTool({
        name: "calendar",
        arguments: { from: "2026-01-01", to: "2026-12-31", assignee: "alex" },
      });
      expect(calendar.isError).toBeFalsy();

      const home = await client.callTool({ name: "home", arguments: {} });
      const homeBody = JSON.parse(toolText(home)) as {
        owner: string;
        no_date: { identifier: string; assignee?: string }[];
      };
      expect(homeBody.owner).toBe("alex");
      expect(homeBody).not.toHaveProperty("assigned_to_owner");
      expect(homeBody.no_date.some((item) => item.assignee === "blair")).toBe(false);

      const disabled = await app.request(
        `/api/v1/server/accounts/${blair.id}`,
        sessionInit(cookie, "PATCH", { disabled: true }),
      );
      expect(disabled.status).toBe(200);
      const refused = await client.callTool({
        name: "create_task",
        arguments: { title: "Off", board: "PPL", assignee: "blair" },
      });
      expect(refused.isError).toBe(true);
      expect(toolText(refused)).toMatch(/disabled.*alex/);
      const unknown = await client.callTool({
        name: "create_task",
        arguments: { title: "Who", board: "PPL", assignee: "@nobody" },
      });
      expect(unknown.isError).toBe(true);
      expect(toolText(unknown)).toMatch(/User not found.*Active users: alex/);
      const disabledFilter = await client.callTool({
        name: "list_tasks",
        arguments: { board: "PPL", assignee: "blair" },
      });
      expect(disabledFilter.isError).toBeFalsy();
      expect((JSON.parse(toolText(disabledFilter)) as { tasks: unknown[] }).tasks).toHaveLength(1);
      const withDisabled = await client.callTool({
        name: "list_users",
        arguments: { include_disabled: true },
      });
      const all = JSON.parse(toolText(withDisabled)) as {
        users: { username: string; disabled: boolean }[];
      };
      expect(all.users.find((user) => user.username === "blair")?.disabled).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("adds a question with suggested answers and returns them in comments", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "suggest");
    const client = await connect(app, token);
    try {
      await client.callTool({ name: "create_board", arguments: { name: "Answers" } });
      const created = await client.callTool({ name: "create_task", arguments: { title: "Pricing" } });
      expect(created.isError).toBeFalsy();
      const identifier = (JSON.parse(toolText(created)) as { task: { identifier: string } }).task.identifier;

      const added = await client.callTool({
        name: "add_comment",
        arguments: {
          task: identifier,
          body: "Which price?",
          needs_answer: true,
          suggested_answers: ["€49", "€99"],
        },
      });
      expect(added.isError).toBeFalsy();
      const question = JSON.parse(toolText(added)) as {
        comment: { id: string; suggested_answers?: string[] };
      };
      expect(question.comment.suggested_answers).toEqual(["€49", "€99"]);

      const listed = await client.callTool({ name: "list_comments", arguments: { task: identifier } });
      const comments = JSON.parse(toolText(listed)) as {
        comments: { id: string; suggested_answers?: string[] }[];
      };
      expect(comments.comments[0]?.suggested_answers).toEqual(["€49", "€99"]);

      const plain = await client.callTool({
        name: "add_comment",
        arguments: { task: identifier, body: "Plain note" },
      });
      expect(plain.isError).toBeFalsy();
      const plainBody = JSON.parse(toolText(plain)) as { comment: Record<string, unknown> };
      expect("suggested_answers" in plainBody.comment).toBe(false);
    } finally {
      await client.close();
    }
  });

  it("keeps null values inside activity change details", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Changes" })),
    );
    const task = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Cleared", boardId: board.id, dueAt: "2026-12-23" }),
      ),
    );
    const cleared = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}`,
      sessionInit(cookie, "PATCH", { dueAt: null }),
    );
    expect(cleared.status).toBe(200);
    const token = await createToken(app, cookie, "changes");
    const client = await connect(app, token);
    try {
      const activity = await client.callTool({
        name: "list_activity",
        arguments: { task: task.identifier },
      });
      expect(activity.isError).toBeFalsy();
      const body = JSON.parse(toolText(activity)) as {
        activity: { action: string; details?: { changes?: { dueAt?: { from: string; to: null } } } }[];
      };
      const entry = body.activity.find((item) => item.action === "task.updated");
      expect(entry?.details?.changes?.dueAt).toEqual({ from: "2026-12-23", to: null });
    } finally {
      await client.close();
    }
  });

  it("answers a database outage during token check with JSON-RPC 503", async () => {
    const { app, db, events, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "outage");
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "outage-test", version: "0.0.0" },
      },
    });
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    const outageDb = (failOnSelect: number) => {
      let selects = 0;
      return new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "select" || prop === "execute") {
            return (...args: unknown[]) => {
              selects += 1;
              if (selects >= failOnSelect) {
                throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
                  code: "ECONNREFUSED",
                });
              }
              return (target[prop] as (...a: unknown[]) => unknown)(...args);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
    for (const failOnSelect of [1]) {
      const res = await handleMcpRequest(
        new Request("http://taskboard.test/mcp", { method: "POST", headers, body }),
        {
          db: outageDb(failOnSelect) as never,
          now: () => new Date(),
          events,
          trustProxy: 0,
          files: createTestFiles().store,
        },
      );
      expect(res.status).toBe(503);
      expect(res.headers.get("content-type")).toContain("application/json");
      const payload = (await res.json()) as {
        jsonrpc?: string;
        id?: unknown;
        error?: { code?: unknown; message?: unknown };
      };
      expect(payload.jsonrpc).toBe("2.0");
      expect(payload.error?.code).toBe(-32603);
      expect(String(payload.error?.message)).toContain("Database is not available right now");
    }
  });

  it("returns an error result for NUL text instead of an internal error", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "nul");
    const client = await connect(app, token);
    try {
      const board = await client.callTool({
        name: "create_board",
        arguments: { name: "NUL" },
      });
      expect(board.isError).toBeFalsy();
      const created = await client.callTool({
        name: "create_task",
        arguments: { title: "Bad\u0000title" },
      });
      expect(created.isError).toBe(true);
      expect(toolText(created)).toBe("Text must not contain NUL characters");
    } finally {
      await client.close();
    }
  });
});
