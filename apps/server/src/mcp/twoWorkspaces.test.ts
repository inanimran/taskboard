import type { Db } from "@taskboard/core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { createApp } from "../app";
import {
  contents,
  missing,
  namedIn,
  type Refs,
  type TwoWorkspaces,
  twoWorkspaces,
  withOneFrom,
} from "../test-two-workspaces";
import { json } from "../test-util";

/** Every MCP tool, taken from the server's own list, used by an agent of one workspace on the other. */

type Args = (r: Refs) => Record<string, unknown>;

const TOOLS: Record<string, Args> = {
  list_boards: () => ({ include_archived: true }),
  get_board: (r) => ({ board: r.board }),
  create_board: () => ({ name: "New" }),
  update_board: (r) => ({ board: r.board, name: "Renamed" }),
  archive_board: (r) => ({ board: r.board2 }),
  unarchive_board: (r) => ({ board: r.archivedBoard }),
  delete_board: (r) => ({ board: r.board2 }),
  create_stage: (r) => ({ board: r.board, name: "New" }),
  update_stage: (r) => ({ stage: r.stage, name: "Renamed" }),
  delete_stage: (r) => ({ board: r.board, stage: r.stage, move_to: r.stage2 }),
  reorder_stages: (r) => ({ board: r.board, stages: [r.stage3, r.stage, r.stage2] }),
  create_label: (r) => ({ board: r.board, name: "New" }),
  update_label: (r) => ({ label: r.label, name: "Renamed" }),
  delete_label: (r) => ({ label: r.label }),
  list_properties: (r) => ({ board: r.board }),
  create_property: (r) => ({ board: r.board, name: "New", type: "text" }),
  update_property: (r) => ({ property: r.property, name: "Renamed" }),
  delete_property: (r) => ({ property: r.property }),
  list_tasks: (r) => ({ board: r.board, assignee: r.member, parent: r.task }),
  get_task: (r) => ({ task: r.task }),
  get_agent_prompt: (r) => ({ task: r.task }),
  create_task: (r) => ({
    title: "New",
    board: r.board,
    stage: r.stage,
    assignee: r.member,
    labels: [r.label],
    properties: { [r.property]: "L" },
    depends_on: [r.task],
  }),
  update_task: (r) => ({
    task: r.child2,
    assignee: r.member,
    parent: r.task2,
    labels: [r.label],
    properties: { [r.property]: "L" },
    depends_on: [r.child],
  }),
  move_task: (r) => ({ task: r.task, board: r.board, stage: r.stage2 }),
  complete_task: (r) => ({ task: r.task }),
  reopen_task: (r) => ({ task: r.task }),
  delete_task: (r) => ({ task: r.task }),
  restore_task: (r) => ({ task: r.gone }),
  duplicate_task: (r) => ({ task: r.task }),
  move_task_to_day: (r) => ({ task: r.task, day: "2026-12-30" }),
  bulk_update_tasks: (r) => ({
    tasks: [r.task, r.child],
    stage: r.stage2,
    assignee: r.member,
    add_labels: [r.label],
    depends_on: [r.task2],
  }),
  undo_batch: (r) => ({ batch_id: r.batch }),
  add_comment: (r) => ({ task: r.task, body: "Hi" }),
  list_comments: (r) => ({ task: r.task }),
  update_comment: (r) => ({ comment: r.comment, body: "Changed" }),
  delete_comment: (r) => ({ comment: r.comment }),
  get_file: (r) => ({ file: r.file }),
  upload_file: (r) => ({ task: r.task, name: "a.txt", content: "Hi" }),
  delete_attachment: (r) => ({ attachment: r.attachment }),
  list_activity: (r) => ({ task: r.task }),
  list_users: () => ({ include_disabled: true }),
  home: () => ({}),
  calendar: (r) => ({ from: "2026-12-01", to: "2026-12-31", assignee: r.member }),
  list_trash: () => ({}),
  restore_trash: (r) => ({ batch_id: `task:${r.gone}` }),
};

/** Further calls of the same tools, for things that do not fit into one. */
const ALSO: [keyof typeof TOOLS, Args][] = [
  ["update_stage", (r) => ({ stage: r.stage, board: r.board, name: "Renamed" })],
  ["update_label", (r) => ({ label: r.label, board: r.board, name: "Renamed" })],
  ["delete_label", (r) => ({ label: r.label, board: r.board })],
  ["update_property", (r) => ({ property: r.property, board: r.board, name: "Renamed" })],
  ["delete_property", (r) => ({ property: r.property, board: r.board })],
  ["list_tasks", (r) => ({ stage: r.stage, label: r.label })],
  ["list_tasks", (r) => ({ board: r.board, property: r.property, property_op: "is_empty" })],
  ["list_tasks", (r) => ({ board: r.board, sort_by_property: r.property })],
  ["create_task", (r) => ({ title: "New", parent: r.task })],
  ["update_task", (r) => ({ task: r.task, board: r.board, stage: r.stage2 })],
  ["update_task", (r) => ({ task: r.child2, add_labels: [r.label] })],
  ["update_task", (r) => ({ task: r.child2, remove_labels: [r.label] })],
  ["update_task", (r) => ({ task: r.child2, add_depends_on: [r.child] })],
  ["update_task", (r) => ({ task: r.child2, remove_depends_on: [r.task2] })],
  ["move_task", (r) => ({ task: r.task, parent: r.task2 })],
  ["bulk_update_tasks", (r) => ({ tasks: [r.task2], board: r.board2 })],
  ["bulk_update_tasks", (r) => ({ tasks: [r.task2], add_depends_on: [r.task] })],
  ["bulk_update_tasks", (r) => ({ tasks: [r.task], remove_labels: [r.label] })],
  ["list_activity", (r) => ({ board: r.board })],
  ["get_file", (r) => ({ file: `![](/api/v1/files/${r.file})` })],
  ["restore_trash", (r) => ({ batch_id: `attachment:${r.goneAttachment}` })],
];

/** The tools that take nothing from a workspace; every other case has to name something of it. */
const TAKE_NOTHING = new Set(["list_boards", "create_board", "list_users", "home", "list_trash"]);

type App = Awaited<ReturnType<typeof createApp>>;

let world: TwoWorkspaces;
beforeAll(async () => {
  world = await twoWorkspaces();
}, 30_000);
vi.setConfig({ testTimeout: 40_000 });

async function rpc<T>(app: App, key: string, method: string, params: object): Promise<T> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  return (await json<{ result: T }>(res)).result;
}

const tool = async (app: App, key: string, name: string, refs: Refs, args = TOOLS[name]) => {
  const result = await rpc<{ isError?: boolean; content: { text: string }[] }>(app, key, "tools/call", {
    name,
    arguments: args?.(refs),
  });
  const text = (result.content[0]?.text ?? "")
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "#")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "@")
    .replace(/\(request [0-9a-f]+\)/g, "(request)");
  return { failed: result.isError === true, text };
};

/** Runs one call from the same state every time, and says whether it changed anything in "main". */
async function tried(key: string, name: string, refs: Refs, args = TOOLS[name]) {
  let answer = { failed: true, text: "", changed: false };
  await world.takenBack(async (app, db: Db) => {
    const before = await contents(db, world.ids.main);
    const said = await tool(app, key, name, refs, args);
    answer = { ...said, changed: (await contents(db, world.ids.main)) !== before };
  });
  return answer;
}

describe("MCP tools across two workspaces", () => {
  it("all have a case here, and none asks for a workspace", async () => {
    const { tools } = await rpc<{ tools: { name: string; inputSchema: { properties?: object } }[] }>(
      world.app,
      world.keys.other,
      "tools/list",
      {},
    );
    expect(Object.keys(TOOLS).filter((name) => !tools.some((item) => item.name === name))).toEqual([]);
    expect(tools.map((item) => item.name).sort()).toEqual(Object.keys(TOOLS).sort());
    for (const item of tools)
      expect(Object.keys(item.inputSchema.properties ?? {})).not.toContain("workspace");
  });

  it("find nothing of the other workspace, and work in their own", async () => {
    const wrong: string[] = [];
    const { keys, main, other } = world;
    for (const [name, args] of [...Object.entries(TOOLS), ...ALSO]) {
      const own = await tried(keys.other, name, other, args);
      if (own.failed || own.changed) wrong.push(`${name} in its own workspace: ${own.text.slice(0, 200)}`);
      const things = namedIn(args);
      if (!TAKE_NOTHING.has(name) && !things.length) wrong.push(`${name} names nothing`);
      // One thing at a time, next to things that are right.
      for (const [place, thing] of things.entries()) {
        const at = `${name} with another ${thing}`;
        const foreign = await tried(keys.other, name, withOneFrom(other, main, place), args);
        const none = await tried(keys.other, name, withOneFrom(other, missing, place), args);
        if (foreign.text !== none.text || foreign.failed !== none.failed) {
          wrong.push(`${at} tells: ${foreign.text} / ${none.text}`);
        }
        if (/of main|Web main|alex|kim/.test(foreign.text)) wrong.push(`${at} shows: ${foreign.text}`);
        if (foreign.changed) wrong.push(`${at} changes main`);
        // The database refuses both alike when nothing before it does; that is a missing check.
        if (/internal|failed query/i.test(foreign.text)) wrong.push(`${at} is not checked: ${foreign.text}`);
        if (own.text === none.text && own.failed === none.failed)
          wrong.push(`${at} answers the same for a missing one: ${own.text.slice(0, 200)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("would be noticed with a case without content", async () => {
    const { keys, other } = world;
    const unnoticed: string[] = [];
    for (const name of Object.keys(TOOLS)) {
      if (TAKE_NOTHING.has(name)) continue;
      const own = await tried(keys.other, name, other, () => ({}));
      const none = await tried(keys.other, name, missing, () => ({}));
      // Refused, or the very same answer as for a missing thing: the test above fails on both.
      if (!own.failed && own.text !== none.text) unnoticed.push(name);
    }
    expect(unnoticed).toEqual([]);
  });

  it("name the workspace to the agent, in what it reads first and in the overviews", async () => {
    const { app, keys, other } = world;
    const hello = await rpc<{ instructions: string }>(app, keys.other, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(hello.instructions).toContain('"Other" (address other)');
    expect(hello.instructions).not.toMatch(/single user/i);
    for (const name of ["list_boards", "home"]) {
      expect(JSON.parse((await tool(app, keys.other, name, other)).text)).toMatchObject({
        workspace: { name: "Other", slug: "other" },
      });
    }
    expect((await tool(app, keys.other, "get_agent_prompt", other)).text).toContain(
      "/other/boards/#?task=WEB-1",
    );
  });
});
