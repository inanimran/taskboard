import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { configureLogging } from "./log";
import { type TwoWorkspaces, twoWorkspaces } from "./test-two-workspaces";
import { json, sessionInit } from "./test-util";

/** Input that makes no sense must be refused in plain words, and never end up in an error or the log. */

vi.setConfig({ testTimeout: 60_000 });

let world: TwoWorkspaces;
beforeAll(async () => {
  world = await twoWorkspaces();
}, 30_000);
afterEach(() => configureLogging({ level: "error", format: "text", write: () => {} }));

const MARK = "Zebra";
const ODD: unknown[] = [
  `${MARK}\u0000`,
  `${MARK}\ud800\r\n\u001b[31m`,
  `${MARK}' or 1=1 --"$1 %s`,
  MARK.repeat(60_000),
  1e308,
  -1,
  2 ** 63,
  "9999-12-31T23:59:59.999Z",
  "+275760-09-13T00:00:00.000Z",
  { [MARK]: 1 },
  [[MARK], null],
  Array(1_500).fill(MARK),
];
const TELLS =
  /select\s+["a-z(]|insert into|failed query|params:|\.ts:\d|\bat async|violates|constraint|of main|Web main/i;

/** Collects what goes wrong in answers and in the log while `run` sends its requests. */
async function problemsOf(
  run: (check: (what: string, status: number, text: string) => void) => Promise<void>,
) {
  const lines: string[] = [];
  configureLogging({ level: "debug", format: "json", write: (line) => lines.push(line) });
  const wrong: string[] = [];
  let count = 0;
  await run((what, status, text) => {
    count += 1;
    if (status >= 500 || /internal error/i.test(text)) wrong.push(`${what}: ${status} ${text.slice(0, 200)}`);
    if (TELLS.test(text)) wrong.push(`${what} tells: ${text.slice(0, 200)}`);
  });
  for (const line of lines) {
    if (line.includes(MARK) || /"level":"error"/.test(line)) wrong.push(`log: ${line.slice(0, 300)}`);
  }
  return { wrong: [...new Set(wrong)], count };
}

/** Whole numbers of requests at once, like several agents would send them. */
async function each<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  const worker = async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await run(item);
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

// It sends thousands of requests, which can take long next to other tests.
it("is refused by every field of every MCP tool", { timeout: 180_000 }, async () => {
  const { app, keys, other } = world;
  const rpc = async (method: string, params: object) => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${keys.other}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return { status: res.status, text: await res.text() };
  };
  type Tool = { name: string; inputSchema: { properties?: object; required?: string[] } };
  const { tools } = (JSON.parse((await rpc("tools/list", {})).text) as { result: { tools: Tool[] } }).result;
  const right: Record<string, unknown> = {
    board: other.board,
    task: other.task,
    title: "x",
    stage: other.stage,
  };
  const calls = tools.flatMap(({ name, inputSchema: { properties = {}, required = [] } }) =>
    Object.keys(properties).flatMap((field) =>
      ODD.map((odd) => {
        const rest = Object.fromEntries(required.map((key) => [key, right[key] ?? "x"]));
        return { name, field, args: { ...rest, [field]: odd } };
      }),
    ),
  );
  const { wrong, count } = await problemsOf((check) =>
    each(calls, async ({ name, field, args }) => {
      const { status, text } = await rpc("tools/call", { name, arguments: args });
      check(`${name} ${field} ${JSON.stringify(args).slice(0, 80)}`, status, text);
    }),
  );
  expect(wrong).toEqual([]);
  expect(count).toBeGreaterThan(1_000);
});

it("is refused by the API in bodies, paths and queries, also when it is no JSON or no text at all", async () => {
  const { app, cookies, other } = world;
  const at = "/api/v1/workspaces/other";
  const bodies: [string, string, Record<string, unknown>][] = [
    ["POST", "/tasks", { title: "x", boardId: other.board }],
    ["PATCH", `/tasks/${other.task}`, {}],
    ["POST", "/tasks/bulk", { ids: [other.task] }],
    ["PATCH", `/boards/${other.board}`, {}],
    ["POST", `/tasks/${other.task}/comments`, { body: "x" }],
    ["PATCH", "/settings", {}],
  ];
  const fields =
    "title notes boardId stageId priority dueAt recurrence labelIds parentTaskId assigneeId dependsOn properties remindOffset ids name key body personal shared".split(
      " ",
    );
  const raw = (text: string | Uint8Array<ArrayBuffer>) => ({
    ...sessionInit(cookies.robin, "POST"),
    body: text,
  });
  const requests: [string, RequestInit][] = [
    ...bodies.flatMap(([method, path, rest]) =>
      [...fields.flatMap((field) => ODD.map((odd) => ({ ...rest, [field]: odd }))), ...ODD].map(
        (body): [string, RequestInit] => [path, sessionInit(cookies.robin, method, body)],
      ),
    ),
    ...[
      new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x3a, 0x31, 0x7d]),
      `{"${MARK}`,
      "[".repeat(50_000),
      `{"title":1e999999,"boardId":"${other.board}"}`,
    ].map((body): [string, RequestInit] => ["/tasks", raw(body)]),
    ...["%00", "%0D%0A", "%E2%80%A8", "%ff%fe", "%", "%ED%A0%80", "x".repeat(8_000), "-1", "1e400"].flatMap(
      (odd) =>
        [
          ["GET", `/tasks/${odd}`],
          ["GET", `/boards/${odd}/cards`],
          ["DELETE", `/stages/${odd}`],
          ["DELETE", `/comments/${odd}`],
          ["GET", `/tasks?q=${odd}`],
          ["GET", `/tasks?limit=${odd}&dueFrom=${odd}`],
          ["GET", `/activity?cursor=${odd}`],
          ["GET", `/calendar?from=${odd}&to=${odd}`],
          ["GET", `/home?asOf=${odd}`],
        ].map(([method = "", path = ""]): [string, RequestInit] => [
          path,
          sessionInit(cookies.robin, method),
        ]),
    ),
  ];
  const { wrong } = await problemsOf((check) =>
    each(requests, async ([path, init]) => {
      const res = await app.request(`${at}${path}`, init);
      const body = String(init.body ?? "").slice(0, 80);
      check(`${init.method} ${path.slice(0, 60)} ${body}`, res.status, await res.text());
    }),
  );
  expect(wrong).toEqual([]);
  // What was sent did not get in the way of anything.
  const me = await json<{ user: { username: string } }>(
    await app.request("/api/v1/auth/me", sessionInit(cookies.robin, "GET")),
  );
  expect(me.user.username).toBe("robin");
});
