import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeRoleIn,
  createApiToken,
  isApiTokenActive,
  listApiTokens,
  MAX_OPEN_INVITES,
  RESERVED_SLUGS,
  removeWorkspaceMember,
  setWorkspaceArchived,
  updateUserAdmin,
} from "@taskboard/platform";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { EventHub } from "./events";
import { configureLogging } from "./log";
import { type TwoWorkspaces, twoWorkspaces } from "./test-two-workspaces";
import { json, readToEnd, sessionInit, setupApp, streamsClosed } from "./test-util";

const PASSWORD = "correct horse";
const HERE = dirname(fileURLToPath(import.meta.url));

let world: TwoWorkspaces;
beforeEach(async () => {
  world = await twoWorkspaces();
}, 20_000);

const request = async (cookie: string, path: string, method = "GET", body?: unknown) =>
  await world.app.request(`/api/v1${path}`, sessionInit(cookie, method, body));
const read = async <T>(cookie: string, path: string) => await json<T>(await request(cookie, path));

async function openStream(headers: Record<string, string>, workspace = "other") {
  const { app, events } = world;
  const before = events.size;
  const res = await app.request(`/api/v1/workspaces/${workspace}/events`, { headers });
  const reader = res.body?.getReader();
  if (!reader) throw new Error("no stream");
  await reader.read();
  expect(events.size).toBe(before + 1);
  return reader;
}
type Reader = Awaited<ReturnType<typeof openStream>>;

/** The next things a stream hears of, as `entity id action`. */
async function next(reader: Reader, count = 1): Promise<string[]> {
  const heard: string[] = [];
  while (heard.length < count) {
    const chunk = await reader.read();
    if (chunk.done) return [...heard, "end"];
    for (const [, data = "{}"] of new TextDecoder().decode(chunk.value).matchAll(/data: (.*)/g)) {
      const { entity, id, action } = JSON.parse(data) as Record<string, string>;
      heard.push(`${entity} ${id} ${action}`);
    }
  }
  return heard;
}

/** What a key gets over REST, on a stream and over MCP. */
async function keyAnswers(key: string) {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const rest = await world.app.request("/api/v1/workspaces/_self/boards", { headers });
  const stream = await world.app.request("/api/v1/workspaces/_self/events", { headers });
  if (stream.ok) await stream.body?.cancel();
  const mcp = await world.app.request("/mcp", {
    method: "POST",
    headers: { ...headers, Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const messages = [];
  for (const res of [rest, stream, mcp]) {
    messages.push(res.ok ? "ok" : (await json<{ error: { message: string } }>(res)).error.message);
  }
  return { status: [rest.status, stream.status, mcp.status], messages };
}
const works = { status: [200, 200, 200], messages: ["ok", "ok", "ok"] };

describe("two workspaces with different people", () => {
  it("show when an account was made and last used only to who manages accounts", async () => {
    const { cookies, db, ids, user } = world;
    const person = async (cookie: string, workspace: string, name: string) =>
      (await read<Record<string, unknown>[]>(cookie, `/workspaces/${workspace}/members`)).find(
        (item) => item.username === name,
      );
    const forOwner = await person(cookies.robin, "other", "sky");
    expect(forOwner).toMatchObject({ role: "member", joinedAt: expect.any(String), openTasks: 1 });
    for (const hidden of ["createdAt", "lastActivityAt", "serverRole"]) {
      expect(forOwner).not.toHaveProperty(hidden);
    }
    const shown = { serverRole: "member", createdAt: expect.any(String), lastActivityAt: expect.any(String) };
    expect(await person(cookies.alex, "main", "kim")).toMatchObject(shown);
    await updateUserAdmin(db, ids.robin, { role: "admin" }, { actorId: user.id });
    expect(await person(cookies.robin, "other", "sky")).toMatchObject(shown);
  });

  it("get only their own live events", async () => {
    const { cookies, keys, events } = world;
    const readers = [
      await openStream({ Cookie: cookies.kim }, "main"),
      await openStream({ Cookie: cookies.sky }),
      await openStream({ Authorization: `Bearer ${keys.other}` }, "_self"),
    ];
    const boards = [];
    for (const [cookie, workspace] of [
      [cookies.alex, "main"],
      [cookies.robin, "other"],
    ] as const) {
      const res = await request(cookie, `/workspaces/${workspace}/boards`, "POST", { name: "New" });
      boards.push((await json<{ id: string }>(res)).id);
    }
    const heard = await Promise.all(readers.map((reader) => next(reader)));
    // The first thing the last two hear of is the later board, their own.
    expect(heard).toEqual([boards[0], boards[1], boards[1]].map((id) => [`board ${id} created`]));
    events.closeAll();
    for (const reader of readers) await readToEnd(reader);
    await streamsClosed(events);
  });
});

describe("what somebody hears about their own workspaces", () => {
  /** Kim joins "other" by a link of Robin's, over HTTP like everything below. */
  async function joinOther(role = "member") {
    const { cookies } = world;
    const made = await request(cookies.robin, "/workspaces/other/invites", "POST", { role });
    const { path } = await json<{ path: string }>(made);
    const token = path.slice(path.indexOf("#") + 1);
    const joined = await request(cookies.kim, "/auth/link/accept", "POST", { token, join: true });
    expect(joined.status).toBe(200);
    return await json<{ workspaces: { slug: string }[] }>(joined);
  }

  it("arrives on the stream of any workspace, so a tab needs only the one it shows", async () => {
    const { cookies, ids, main, events } = world;
    const kim = main.member;
    const tab = await openStream({ Cookie: cookies.kim }, "main");
    const about = (action: string) => `workspace ${ids.other} ${action}`;

    expect((await joinOther()).workspaces.map((item) => item.slug)).toEqual(["main", "other"]);
    expect(await next(tab)).toEqual([about("joined")]);
    const act = async (method: string, path: string, body?: unknown, cookie = cookies.robin) =>
      expect((await request(cookie, path, method, body)).status, `${method} ${path}`).toBeLessThan(300);
    await act("PATCH", `/workspaces/other/members/${kim}`, { role: "admin" });
    await act("PATCH", "/workspaces/other", { name: "Another" });
    await act("PATCH", `/server/workspaces/${ids.other}`, { slug: "another" }, cookies.alex);
    await act("POST", "/workspaces/another/archive");
    await act("POST", "/workspaces/another/unarchive");
    await act("POST", "/workspaces/another/owner", { userId: kim });
    expect(await next(tab, 6)).toEqual([...Array(5).fill(about("updated")), about("owner")]);
    await act("POST", `/workspaces/another/owner`, { userId: ids.robin }, cookies.kim);
    await act("DELETE", `/workspaces/another/members/${kim}`);
    expect(await next(tab, 2)).toEqual([about("owner"), about("left")]);
    // The last word is their account's own change, which concerns them everywhere.
    await act("PATCH", `/server/accounts/${kim}`, { username: "kim2" }, cookies.alex);
    expect(await next(tab)).toEqual([`user ${kim} updated`]);
    await tab.cancel();
    await streamsClosed(events);
  });

  it("never reaches somebody else, or a key", async () => {
    const { cookies, keys, events } = world;
    const others = [
      await openStream({ Cookie: cookies.robin }),
      await openStream({ Authorization: `Bearer ${keys.main}` }, "main"),
    ];
    await joinOther();
    await request(cookies.robin, "/workspaces/other/boards", "POST", { name: "Last" });
    await request(cookies.alex, "/workspaces/main/boards", "POST", { name: "Last" });
    const [robin, key] = [await next(others[0] as Reader, 3), await next(others[1] as Reader)];
    // Robin hears of the link and of a new person in the workspace, not of Kim's own "joined".
    expect(robin.map((item) => item.split(" ")[0])).toEqual(["user_link", "user", "board"]);
    expect(key.join()).toMatch(/^board/);
    for (const reader of others) await reader.cancel();
    await streamsClosed(events);
  });
});

describe("losing access", () => {
  const ends: [string, () => Promise<Response>][] = [
    [
      "being removed",
      () => request(world.cookies.robin, `/workspaces/other/members/${world.ids.sky}`, "DELETE"),
    ],
    ["leaving", () => request(world.cookies.sky, "/workspaces/other/leave", "POST")],
  ];
  it.each(ends)("through %s stops keys and open streams, alike over REST and MCP", async (_name, end) => {
    const { cookies, events } = world;
    const made = await request(cookies.sky, "/workspaces/other/tokens", "POST", { name: "mine" });
    const { token: key } = await json<{ token: string }>(made);
    expect(await keyAnswers(key)).toEqual(works);
    await streamsClosed(events);
    const others = await openStream({ Cookie: cookies.robin });
    const gone = [
      await openStream({ Cookie: cookies.sky }),
      await openStream({ Authorization: `Bearer ${key}` }, "_self"),
    ];
    expect((await end()).status).toBe(204);
    for (const reader of gone) await readToEnd(reader);
    expect(events.size).toBe(1);
    const refused = await keyAnswers(key);
    expect(refused).toEqual(await keyAnswers("tb_nothing"));
    expect(refused.status).toEqual([401, 401, 401]);
    expect(await next(others)).toEqual([`user ${world.ids.sky} updated`]);
    expect((await read<{ workspaces: unknown[] }>(cookies.sky, "/auth/me")).workspaces).toEqual([]);
    await others.cancel();
    await streamsClosed(events);
  });

  it("while a workspace is archived pauses keys and streams, and they work again after it", async () => {
    const { cookies, keys, events } = world;
    const kept = await openStream({ Cookie: cookies.kim }, "main");
    const gone = [
      await openStream({ Cookie: cookies.sky }),
      await openStream({ Authorization: `Bearer ${keys.other}` }, "_self"),
    ];
    expect((await request(cookies.robin, "/workspaces/other/archive", "POST")).status).toBe(200);
    for (const reader of gone) await readToEnd(reader);
    expect((await keyAnswers(keys.other)).status).toEqual([401, 401, 401]);
    expect((await request(cookies.sky, "/workspaces/other/events")).status).toBe(409);
    const [mine] = (await read<{ workspaces: unknown[] }>(cookies.sky, "/auth/me")).workspaces;
    expect(mine).toMatchObject({ archivedAt: expect.any(String), owner: { username: "robin" } });
    expect((await request(cookies.robin, "/workspaces/other/unarchive", "POST")).status).toBe(200);
    expect(await keyAnswers(keys.other)).toEqual(works);
    await kept.cancel();
    await streamsClosed(events);
  });

  it("in one workspace leaves the same person's key and stream in another alone", async () => {
    const { db, events, app, ids, main, cookies } = world;
    await db.execute(
      `insert into workspace_members (workspace_id, user_id, role) values ('${ids.other}', '${main.member}', 'member')`,
    );
    const [inMain, inOther] = [
      await createApiToken(db, { userId: main.member, workspaceId: ids.main }, "agent", new Date()),
      await createApiToken(db, { userId: main.member, workspaceId: ids.other }, "agent", new Date()),
    ];
    const keep = await openStream({ Authorization: `Bearer ${inMain.token}` }, "main");
    const gone = await openStream({ Authorization: `Bearer ${inOther.token}` });
    await request(cookies.robin, `/workspaces/other/members/${main.member}`, "DELETE");
    await readToEnd(gone);
    expect(events.size).toBe(1);
    const boards = await app.request("/api/v1/workspaces/_self/boards", {
      headers: { Authorization: `Bearer ${inMain.token}` },
    });
    expect(boards.status).toBe(200);
    await keep.cancel();
    await streamsClosed(events);
  });

  it("is noticed by a stream's own check, should nobody tell it", async () => {
    const { db, ids, user } = world;
    const { record } = await createApiToken(
      db,
      { userId: ids.sky, workspaceId: ids.other },
      "agent",
      new Date(),
    );
    const state = async () => [
      await activeRoleIn(db, ids.other, ids.sky),
      await isApiTokenActive(db, { workspaceId: ids.other, id: record.id }),
    ];
    expect(await state()).toEqual(["member", true]);
    await setWorkspaceArchived(db, ids.other, true, { actorId: ids.robin });
    expect(await state()).toEqual([null, false]);
    await setWorkspaceArchived(db, ids.other, false, { actorId: ids.robin });
    await updateUserAdmin(db, ids.sky, { disabled: true }, { actorId: user.id });
    expect(await state()).toEqual([null, false]);
    await updateUserAdmin(db, ids.sky, { disabled: false }, { actorId: user.id });
    await removeWorkspaceMember(db, { workspaceId: ids.other, userId: ids.sky }, { actorId: ids.robin });
    expect(await state()).toEqual([null, false]);
    expect(await listApiTokens(db, { userId: ids.sky, workspaceId: ids.other })).toEqual([]);
  });
});

describe("handing a workspace over from the server's side", () => {
  it("is logged with who, which workspace, from whom and to whom, and told to everybody in it", async () => {
    const { cookies, ids, events } = world;
    const records: Record<string, unknown>[] = [];
    configureLogging({ level: "info", format: "json", write: (line) => records.push(JSON.parse(line)) });
    const give = () =>
      request(cookies.alex, `/server/workspaces/${ids.other}/owner`, "POST", { userId: ids.sky });
    const candidates = () => request(cookies.alex, `/server/workspaces/${ids.other}/owner-candidates`);
    // While its owner is there it is none of the server's business, not even that it exists.
    for (const res of [await give(), await candidates()]) {
      expect([res.status, await json(res)]).toEqual([
        404,
        { error: { code: "not_found", message: "Workspace not found" } },
      ]);
    }
    await request(cookies.alex, `/server/accounts/${ids.robin}`, "PATCH", { disabled: true });
    const member = await openStream({ Cookie: cookies.sky });
    expect((await give()).status).toBe(200);
    expect(await next(member, 3)).toEqual([
      `user ${ids.robin} updated`,
      `user ${ids.sky} updated`,
      `workspace ${ids.other} owner`,
    ]);
    expect(records.filter((record) => record.msg === "workspace has a new owner")).toMatchObject([
      {
        component: "workspaces",
        actor: "alex",
        workspaceId: ids.other,
        fromUserId: ids.robin,
        toUserId: ids.sky,
      },
    ]);
    configureLogging({ level: "error", format: "json", write: () => {} });
    await member.cancel();
    await streamsClosed(events);
  });
});

describe("finding out whether an account exists", () => {
  const SAYS = "That username or email can't be used.";

  async function newLink(): Promise<string> {
    const made = await request(world.cookies.robin, "/workspaces/other/invites", "POST", { role: "member" });
    expect(made.status).toBe(201);
    const { path } = await json<{ path: string }>(made);
    return path.slice(path.indexOf("#") + 1);
  }
  const use = async (token: string, form: Record<string, string>) => {
    const res = await world.app.request(
      "/api/v1/auth/link/accept",
      sessionInit("", "POST", {
        token,
        password: "some password",
        username: "fresh",
        email: "fresh@example.com",
        ...form,
      }),
    );
    return { status: res.status, message: (await json<{ error?: { message: string } }>(res)).error?.message };
  };

  it("through a link says the same for a username and an email, and stops after 10 tries an hour", async () => {
    const token = await newLink();
    const says = { status: 409, message: `${SAYS} If you already have an account, sign in instead.` };
    expect(await use(token, { username: "alex" })).toEqual(says);
    expect(await use(token, { email: "alex@example.com" })).toEqual(says);
    // Other mistakes in the form do not use up tries.
    for (let i = 0; i < 12; i += 1) expect((await use(token, { password: "short" })).status).toBe(400);
    const many = await Promise.all(Array.from({ length: 12 }, () => use(token, { username: "kim" })));
    expect(many.filter((answer) => answer.status === 409)).toHaveLength(8);
    expect(many.filter((answer) => answer.status === 429)).toHaveLength(4);
    // Then it no longer tells a taken name from a free one.
    expect((await use(token, {})).status).toBe(429);
  });

  it("never uses up somebody else's tries, on other links or with other accounts", async () => {
    const [one, two] = [await newLink(), await newLink()];
    for (let i = 0; i < 12; i += 1) await use(one, { username: "alex" });
    expect((await use(one, {})).status).toBe(429);
    // Another person on another link of the same maker still has all of theirs, and can join.
    for (let i = 0; i < 9; i += 1) expect((await use(two, { username: "alex" })).status).toBe(409);
    expect((await use(two, {})).status).toBe(200);
    // Nor does it touch the accounts of the maker or of members.
    const { cookies } = world;
    const rename = (cookie: string, username: string) =>
      request(cookie, "/auth/username", "POST", { current: PASSWORD, username });
    for (let i = 0; i < 11; i += 1) await rename(cookies.sky, "alex");
    expect((await rename(cookies.sky, "sky2")).status).toBe(429);
    expect((await rename(cookies.robin, "robin2")).status).toBe(200);
  });

  it("is bounded by how many links one person makes in a day, in all workspaces together", async () => {
    const { db, ids, cookies, main, user } = world;
    const made = async (n: number, workspace: string, maker: string, hoursAgo: number) =>
      await db.execute(
        `insert into workspace_invites (workspace_id, id, token_hash, role, created_by_user_id, created_at, expires_at, revoked_at)
         select '${workspace}', gen_random_uuid()::text, gen_random_uuid()::text, 'member', '${maker}',
           now() - interval '${hoursAgo} hours', now() + interval '6 days', now() from generate_series(1, ${n})`,
      );
    // Two links came with the world. Links that were stopped count as well, or stopping them would be a way around.
    await made(30, ids.main, ids.robin, 23);
    await made(17, ids.other, ids.robin, 1);
    await made(40, ids.other, ids.robin, 25);
    await made(60, ids.main, user.id, 25);
    await newLink();
    const make = (cookie: string, workspace: string) =>
      request(cookie, `/workspaces/${workspace}/invites`, "POST", { role: "member" });
    const refused = await make(cookies.robin, "other");
    expect([refused.status, (await json<{ error: { message: string } }>(refused)).error.message]).toEqual([
      409,
      "You have made 50 links in the last 24 hours. Try again later",
    ]);
    // The server's owner has the same limit, of their own.
    expect((await make(cookies.alex, "main")).status).toBe(201);
    await made(48, ids.main, user.id, 1);
    expect((await make(cookies.alex, "main")).status).toBe(409);
    expect(main.member).toBeTruthy();
  });

  it("by changing one's own name or email stops after 10 tries an hour", async () => {
    const { cookies } = world;
    const change = async (field: "username" | "email", value: string, cookie = cookies.sky) => {
      const res = await request(cookie, `/auth/${field}`, "POST", { current: PASSWORD, [field]: value });
      return {
        status: res.status,
        message: (await json<{ error?: { message: string } }>(res)).error?.message,
      };
    };
    expect(await change("username", "alex")).toEqual({ status: 409, message: SAYS });
    expect(await change("email", "alex@example.com")).toEqual({ status: 409, message: SAYS });
    expect((await change("username", "not a name")).status).toBe(400);
    for (let i = 0; i < 8; i += 1) expect((await change("username", "kim")).status).toBe(409);
    expect((await change("username", "kim")).status).toBe(429);
    expect((await change("email", "free@example.com")).status).toBe(429);
    expect((await change("username", "robin2", cookies.robin)).status).toBe(200);
  });

  it("is no secret from who sees all accounts, and is told exactly", async () => {
    const res = await request(world.cookies.alex, "/server/accounts", "POST", {
      username: "sky",
      email: "x@example.com",
      password: "some password",
    });
    expect([res.status, await json(res)]).toEqual([
      409,
      { error: { code: "conflict", message: "That username is already taken" } },
    ]);
  });

  it("is limited further by the links somebody may have open at once", async () => {
    // One was made with the world.
    for (let i = 1; i < MAX_OPEN_INVITES; i += 1) await newLink();
    const more = () => request(world.cookies.robin, "/workspaces/other/invites", "POST", { role: "member" });
    const refused = await more();
    expect([refused.status, (await json<{ error: { message: string } }>(refused)).error.message]).toEqual([
      409,
      "You already have 20 open links here. Revoke one you no longer need",
    ]);
    await request(world.cookies.robin, `/workspaces/other/invites/${world.other.invite}`, "DELETE");
    expect((await Promise.all([more(), more()])).map((res) => res.status).sort()).toEqual([201, 409]);
  });
});

describe("reserved addresses", () => {
  /** The first part of an address when a workspace could have it as its own. */
  const topOf = (path: string) => /^\/([a-z0-9-]+)(?:\/|$)/.exec(path)?.[1];

  it("cover everything the server and the web app answer at the top", async () => {
    const { db } = await setupApp();
    const app = await createApp({ db, events: new EventHub() });
    const web = resolve(HERE, "../../frontend");
    const router = readFileSync(resolve(web, "src/router.tsx"), "utf8");
    const used = new Set([
      ...app.routes.map((route) => topOf(route.path)),
      ...[...router.matchAll(/path: "(\/[^"]*)"/g)].map((match) => topOf(match[1] ?? "")),
      // Where the build puts its files; the web app has no other ones at the top.
      "assets",
    ]);
    used.delete(undefined);
    expect(existsSync(resolve(web, "public"))).toBe(false);
    expect([...used]).toEqual(expect.arrayContaining(["api", "mcp", "healthz", "login", "link", "settings"]));
    expect([...used].filter((name) => !RESERVED_SLUGS.has(String(name)))).toEqual([]);
  });
});

it("ends a stream whose reader was removed while it opened", async () => {
  const { app, db, events, cookies, ids } = world;
  const pool = (db as unknown as { $client: { query: (...args: unknown[]) => Promise<unknown> } }).$client;
  const query = pool.query.bind(pool);
  const subscribe = events.subscribe.bind(events);
  // The sign-in check is over and nobody listens yet: the removal cannot tell this stream.
  events.subscribe = (listener) => {
    const removed = removeWorkspaceMember(
      db,
      { workspaceId: ids.other, userId: ids.sky },
      { actorId: ids.robin },
    );
    pool.query = async (...args) => {
      await removed;
      return await query(...args);
    };
    return subscribe(listener);
  };
  const res = await app.request("/api/v1/workspaces/other/events", { headers: { Cookie: cookies.sky } });
  expect(res.status).toBe(200);
  events.publish(
    { entity: "task", id: "secret", boardId: null, action: "updated" },
    { workspaceIds: [ids.other] },
  );
  const reader = res.body?.getReader();
  if (!reader) throw new Error("no stream");
  let heard = "";
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    heard += new TextDecoder().decode(chunk.value);
  }
  expect(heard).toBe(": connected\n\n");
  await streamsClosed(events);
});

it("names only places of the workspace in its trash", async () => {
  const { cookies, other } = world;
  await request(cookies.robin, `/workspaces/other/boards/${other.board2}`, "DELETE");
  await request(cookies.robin, `/workspaces/other/tasks/${other.task}`, "DELETE");
  type Trash = { items: { type: string; identifier: string | null; boardName: string | null }[] };
  const trash = await read<Trash>(cookies.sky, "/workspaces/other/trash?limit=100");
  expect(new Set(trash.items.map((item) => item.type))).toEqual(
    new Set(["board", "stage", "task", "comment", "attachment"]),
  );
  for (const item of trash.items) {
    expect(item.boardName, item.type).toBe(item.type === "board" ? null : "Web other");
    expect(Boolean(item.identifier), item.type).toBe(!["board", "stage"].includes(item.type));
  }
  expect(JSON.stringify(trash)).not.toMatch(/of main|Web main/);
});
