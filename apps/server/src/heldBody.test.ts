import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import type { Db } from "@taskboard/core";
import {
  removeWorkspaceMember,
  revokeAnyApiToken,
  setWorkspaceArchived,
  updateUserAdmin,
} from "@taskboard/platform";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BodyLimit, readBody } from "./body";
import { contents, type TwoWorkspaces, twoWorkspaces } from "./test-two-workspaces";
import { sessionInit } from "./test-util";

/** Requests over a real connection whose headers arrive long before their body does. */

let world: TwoWorkspaces;
let server: ReturnType<typeof serve>;
let port = 0;
beforeAll(async () => {
  world = await twoWorkspaces();
  await new Promise<void>((ready) => {
    server = serve({ fetch: world.app.fetch, port: 0, hostname: "127.0.0.1" }, (info: AddressInfo) => {
      port = info.port;
      ready();
    });
  });
}, 30_000);
afterAll(() => {
  if ("closeAllConnections" in server) server.closeAllConnections();
  server.close();
});

type Answer = { status: number; text: string; connection: string | undefined };

/** Sends the headers now; the returned function sends the body. */
async function hold(method: string, path: string, headers: Record<string, string>, body: string) {
  const req = httpRequest({
    port,
    method,
    path,
    agent: false,
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...headers },
  });
  const answer = new Promise<Answer>((resolve, reject) => {
    req.on("error", reject);
    req.on("response", (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        text += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text, connection: res.headers.connection }));
      res.on("error", reject);
    });
  });
  answer.catch(() => {});
  req.flushHeaders();
  // Long enough for the first sign-in check to let it in.
  await new Promise((resolve) => setTimeout(resolve, 150));
  return {
    answer,
    send: () => {
      req.end(body);
      return answer;
    },
  };
}

const call = (name: string, args: object) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

/** Requests of Sky, once with the session and once with a key, that would show or change something. */
function requestsOfSky(key: string) {
  const { other, cookies } = world;
  const at = "/api/v1/workspaces/other";
  const session = { Cookie: cookies.sky, "X-Taskboard": "1" };
  const bearer = { Authorization: `Bearer ${key}` };
  const mcp = { ...bearer, Accept: "application/json, text/event-stream" };
  const writes: [string, string, object][] = [
    ["POST", `${at}/tasks`, { title: "Late", boardId: other.board }],
    ["PATCH", `${at}/tasks/${other.task}`, { title: "Late" }],
    ["POST", `${at}/tasks/bulk`, { ids: [other.task], priority: "low" }],
  ];
  return {
    bySession: writes.map(
      ([method, path, body]) =>
        () =>
          hold(method, path, session, JSON.stringify(body)),
    ),
    byKey: [
      ...writes.map(
        ([method, path, body]) =>
          () =>
            hold(method, path, bearer, JSON.stringify(body)),
      ),
      ...[
        call("list_tasks", {}),
        call("get_task", { task: other.task }),
        call("create_task", { title: "Late", board: other.board }),
        call("delete_board", { board: other.board }),
        `[${call("list_tasks", {})},${call("create_task", { title: "Late", board: other.board })}]`,
      ].map((body) => () => hold("POST", "/mcp", mcp, body)),
    ],
  };
}

describe("a body that arrives after the access ended", () => {
  type Change = (db: Db) => Promise<unknown>;
  const now = new Date();
  const actor = () => ({ actorId: world.ids.robin });
  const member = () => ({ workspaceId: world.ids.other, userId: world.ids.sky });
  const cases: [string, number | null, number, () => Change][] = [
    ["archiving", 409, 401, () => (db) => setWorkspaceArchived(db, world.ids.other, true, actor())],
    [
      "stopping the key",
      null,
      401,
      () => (db) =>
        revokeAnyApiToken(db, { ...actor(), workspaceId: world.ids.other, id: skyKey.record.id }, now),
    ],
    [
      "turning the account off",
      401,
      401,
      () => (db) => updateUserAdmin(db, world.ids.sky, { disabled: true }, { actorId: world.user.id }),
    ],
    ["a removal", 404, 401, () => (db) => removeWorkspaceMember(db, member(), actor())],
  ];
  let skyKey: { token: string; record: { id: string } };
  it.each(cases)("shows and changes nothing after %s", async (what, sessionStatus, keyStatus, change) => {
    const { app, db, cookies, ids } = world;
    // Undone at the end of each case except for the key, which every case makes anew.
    const made = await app.request(
      "/api/v1/workspaces/other/tokens",
      sessionInit(cookies.sky, "POST", { name: `before ${what}` }),
    );
    expect(made.status).toBe(201);
    skyKey = (await made.json()) as typeof skyKey;
    const { bySession, byKey } = requestsOfSky(skyKey.token);
    const held = [
      ...(sessionStatus === null ? [] : bySession.map((start) => ({ start, status: sessionStatus }))),
      ...byKey.map((start) => ({ start, status: keyStatus })),
    ];
    const open = await Promise.all(held.map(({ start }) => start()));
    await change()(db);
    const before = await contents(db, ids.other);
    const answers = await Promise.all(open.map(({ send }) => send()));
    expect(answers.map(({ status }) => status)).toEqual(held.map(({ status }) => status));
    for (const { text } of answers) expect(text).not.toMatch(/Secret|Second|Late/);
    expect(await contents(db, ids.other)).toBe(before);

    if (what === "archiving") await setWorkspaceArchived(db, ids.other, false, actor());
    if (what === "turning the account off") {
      await updateUserAdmin(db, ids.sky, { disabled: false }, { actorId: world.user.id });
      cookies.sky = (await world.login("sky", "correct horse")).cookie;
    }
  });
});

it("lets a slow body in as long as the access lasts", async () => {
  const { cookies, main } = world;
  const held = await hold(
    "POST",
    "/api/v1/workspaces/main/tasks",
    { Cookie: cookies.kim, "X-Taskboard": "1" },
    JSON.stringify({ title: "Slow ✓", boardId: main.board }),
  );
  const { status, text } = await held.send();
  expect(status).toBe(201);
  expect(JSON.parse(text)).toMatchObject({ title: "Slow ✓" });
});

it("takes requests without a body, or with an empty one", async () => {
  const headers = { Cookie: world.cookies.alex, "X-Taskboard": "1" };
  const at = `http://127.0.0.1:${port}/api/v1/workspaces/main`;
  const { goneStage, stage3 } = world.main;
  const send = (method: string, path: string, body?: string) =>
    fetch(`${at}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
  expect((await send("DELETE", `/stages/${goneStage}`)).status).toBe(404);
  expect((await send("DELETE", `/stages/${stage3}`)).status).toBe(200);
  expect((await send("POST", `/stages/${stage3}/restore`, "")).status).toBe(200);
});

it("finds the workspace in a path with a line break in it", async () => {
  const headers = { Cookie: world.cookies.alex, "X-Taskboard": "1" };
  for (const odd of ["%0A", "a%0D%0Ab", "%E2%80%A8", "%E2%80%A9"]) {
    for (const [workspace, message] of [
      ["main", /not found/i],
      ["other", /Workspace not found/],
      [`main${odd}`, /Workspace not found/],
    ] as const) {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/workspaces/${workspace}/tasks/${odd}`, {
        headers,
      });
      expect(res.status, `${workspace} ${odd}`).toBe(404);
      expect(await res.text()).toMatch(message);
    }
  }
});

it("answers a stranger before the body and closes the connection", async () => {
  for (const path of ["/api/v1/workspaces/main/tasks", "/mcp", "/api/v1/auth/password"]) {
    const { answer } = await hold("POST", path, { Authorization: "Bearer tb_wrong" }, "x".repeat(1000));
    expect((await answer).status, path).toBe(401);
  }
});

it("refuses a large body without a sign-in at once", async () => {
  const big = JSON.stringify({ username: "alex", password: "x".repeat(70_000) });
  const { answer } = await hold("POST", "/api/v1/auth/login", { "X-Taskboard": "1" }, big);
  expect(await answer).toMatchObject({ status: 413, connection: "close" });
});

describe("reading a body", () => {
  const limit: BodyLimit = { maxBytes: 10, timeoutMs: 60 };
  const from = (chunks: string[], pauseMs = 0, headers: Record<string, string> = {}) => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, pauseMs));
        const chunk = chunks.shift();
        if (chunk === undefined) controller.close();
        else controller.enqueue(new TextEncoder().encode(chunk));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request("http://test/", {
      method: "POST",
      headers,
      body: stream,
      duplex: "half",
    } as RequestInit);
    return { req, cancelled: () => cancelled };
  };

  it("puts the pieces together", async () => {
    const body = await readBody(from(["ab", "c", "def"]).req, limit);
    expect(new TextDecoder().decode(body ?? undefined)).toBe("abcdef");
  });

  it("gives up on one that is sent a byte at a time", async () => {
    const slow = from(Array(100).fill("a"), 20);
    await expect(readBody(slow.req, { ...limit, maxBytes: 1000 })).rejects.toMatchObject({ status: 408 });
    expect(slow.cancelled()).toBe(true);
  });

  it("stops at the limit, whatever the length said", async () => {
    const lying = from(["a".repeat(8), "b".repeat(8), "c".repeat(8)], 0, { "Content-Length": "3" });
    await expect(readBody(lying.req, limit)).rejects.toMatchObject({ status: 413 });
    expect(lying.cancelled()).toBe(true);
    const announced = from(["a"], 0, { "Content-Length": "11" });
    await expect(readBody(announced.req, limit)).rejects.toMatchObject({ status: 413 });
  });

  it("finds none where there is none", async () => {
    expect(await readBody(new Request("http://test/", { method: "POST" }), limit)).toBeNull();
    expect(await readBody(from([]).req, limit)).toEqual(new Uint8Array());
  });
});
