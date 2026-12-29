import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "@taskboard/core";
import {
  createApiToken,
  createInvite,
  createResetLink,
  createWorkspace,
  leaveWorkspace,
  RESERVED_SLUGS,
  removeWorkspaceMember,
  setWorkspaceArchived,
  updateUserAdmin,
} from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import { EventHub } from "./events";
import {
  addAccount,
  json,
  readToEnd,
  sessionInit,
  setupApp,
  streamsClosed,
  TEST_USER,
  workspaceIdOf,
} from "./test-util";

const PASSWORD = "correct horse";
const HERE = dirname(fileURLToPath(import.meta.url));

/** Alex's workspace with Kim, and "Other" with Robin and Sky, who are nowhere else. */
async function setup() {
  const { app, db, events, login, user: alex } = await setupApp();
  const first = await workspaceIdOf(db);
  const kim = await addAccount(db, "kim", PASSWORD);
  const robin = await addAccount(db, "robin", PASSWORD);
  const sky = await addAccount(db, "sky", PASSWORD);
  const input = { name: "Other", slug: "other", ownerId: robin.id };
  const { id: second } = await createWorkspace(db, input, { actorId: alex.id });
  const join = async (workspaceId: string, actorId: string, userId: string, role = "member") => {
    const { token } = await createInvite(db, { workspaceId, role }, new Date(), { actorId });
    const { cookie } = await login((userId === sky.id ? sky : kim).username, PASSWORD);
    return await post(cookie, "/auth/link/accept", { token, join: true });
  };
  const request = async (cookie: string, path: string, method = "GET", body?: unknown) =>
    await app.request(`/api/v1${path}`, sessionInit(cookie, method, body));
  const post = (cookie: string, path: string, body: unknown) => request(cookie, path, "POST", body);
  for (const person of [robin, sky]) await leaveWorkspace(db, first, { actorId: person.id });
  expect((await join(second, robin.id, sky.id)).status).toBe(200);
  const cookies = Object.fromEntries(
    await Promise.all(
      [TEST_USER.username, "kim", "robin", "sky"].map(async (name) => [
        name,
        (await login(name, PASSWORD)).cookie,
      ]),
    ),
  ) as Record<"alex" | "kim" | "robin" | "sky", string>;
  return { app, db, events, first, second, alex, kim, robin, sky, cookies, request, post, join };
}

type World = Awaited<ReturnType<typeof setup>>;

const newKey = async ({ post }: World, cookie: string) =>
  (await json<{ token: string }>(await post(cookie, "/tokens", { name: "agent" }))).token;

/** What a key gets over REST, on a stream and over MCP. */
async function keyAnswers({ app }: World, key: string) {
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const rest = await app.request("/api/v1/boards", { headers });
  const stream = await app.request("/api/v1/events", { headers });
  if (stream.ok) await stream.body?.cancel();
  const mcp = await app.request("/mcp", {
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

async function openStream({ app, events }: World, headers: Record<string, string>) {
  const before = events.size;
  const reader = (await app.request("/api/v1/events", { headers })).body?.getReader();
  if (!reader) throw new Error("no stream");
  await reader.read();
  expect(events.size).toBe(before + 1);
  return reader;
}

describe("two workspaces with different people", () => {
  it("each show only their own people, keys and links", async () => {
    const world = await setup();
    const { cookies, request, post } = world;
    await newKey(world, cookies.kim);
    await newKey(world, cookies.sky);
    await post(cookies.alex, "/users/links", { kind: "invite", role: "member" });
    // Alex manages Sky's account on the server, which is no business of this workspace's pages.
    const reset = await createResetLink(world.db, world.sky.id, new Date(), { actorId: world.alex.id });
    const seen = async (cookie: string, path: string) =>
      JSON.stringify(await json(await request(cookie, path)));
    const pages = [
      "/users",
      "/tokens?all=true",
      "/users/links",
      "/tokens",
      "/auth/me",
      "/settings",
      "/boards",
    ];
    for (const path of pages) {
      const theirs = await seen(cookies.robin, path);
      expect(theirs, path).not.toMatch(/alex|kim/);
      const mine = await seen(cookies.alex, path);
      expect(mine, path).not.toMatch(/robin|sky/);
    }
    expect(await seen(cookies.robin, "/users/links")).toBe("[]");
    expect(await seen(cookies.alex, "/users/links")).not.toContain(reset.record.id);
    const names = (await json<{ username: string }[]>(await request(cookies.sky, "/users"))).map(
      (user) => user.username,
    );
    expect(names).toEqual(["robin", "sky"]);
  });

  it("tell a workspace's owner about accounts elsewhere exactly as about none", async () => {
    const { cookies, request, post, alex, kim } = await setup();
    const { robin } = cookies;
    const calls = (id: string) => [
      request(robin, `/users/${id}`, "PATCH", { role: "admin" }),
      request(robin, `/users/${id}`, "PATCH", { username: "x" }),
      request(robin, `/users/${id}`, "PATCH", { disabled: true }),
      post(robin, `/users/${id}/password`, { password: "new password" }),
      post(robin, "/users/links", { kind: "reset", userId: id }),
      post(robin, "/tasks", { title: "New", assigneeId: id }),
      request(robin, `/tasks?assigneeId=${id}`),
    ];
    const answers = async (id: string) =>
      Promise.all((await Promise.all(calls(id))).map(async (res) => `${res.status} ${await res.text()}`));
    const none = await answers("nobody");
    expect(none.map((text) => text.slice(0, 3))).toEqual(["404", "403", "403", "403", "403", "400", "200"]);
    for (const id of [alex.id, kim.id]) expect(await answers(id)).toEqual(none);
    // Typing in details takes the right on the server, so a taken name cannot be tried out either.
    for (const username of ["kim", "free-name"]) {
      const res = await post(robin, "/users", { username, email: "a@example.com", password: "new password" });
      expect([res.status, await res.text()]).toEqual([403, expect.stringContaining("Only an admin")]);
    }
  });

  it("show when an account was made and last used only to who manages accounts", async () => {
    const { cookies, request, second, robin, db, alex } = await setup();
    const person = async (cookie: string, name: string) =>
      (await json<Record<string, unknown>[]>(await request(cookie, "/users"))).find(
        (user) => user.username === name,
      );
    const forOwner = await person(cookies.robin, "sky");
    expect(forOwner).toMatchObject({ role: "member", openTasks: 0 });
    expect(forOwner).not.toHaveProperty("lastActivityAt");
    expect(forOwner).not.toHaveProperty("serverRole");
    expect(await person(cookies.alex, "kim")).toMatchObject({
      role: "member",
      serverRole: "member",
      lastActivityAt: expect.any(String),
    });
    await updateUserAdmin(db, robin.id, { role: "admin" }, { actorId: alex.id });
    expect(await person(cookies.robin, "sky")).toMatchObject({ lastActivityAt: expect.any(String) });
    expect((await json<{ user: unknown }>(await request(cookies.robin, "/auth/me"))).user).toMatchObject({
      role: "owner",
      serverRole: "admin",
    });
    expect(second).toBeTruthy();
  });

  it("get only their own live events", async () => {
    const world = await setup();
    const { cookies, post, events } = world;
    const key = await newKey(world, cookies.sky);
    const readers = [
      await openStream(world, { Cookie: cookies.kim }),
      await openStream(world, { Cookie: cookies.sky }),
      await openStream(world, { Authorization: `Bearer ${key}` }),
    ];
    const next = async (index: number) =>
      new TextDecoder().decode((await readers[index]?.read())?.value ?? new Uint8Array());
    const boards = [];
    for (const cookie of [cookies.alex, cookies.robin]) {
      const res = await post(cookie, "/boards", { name: "New" });
      boards.push((await json<{ id: string }>(res)).id);
    }
    expect(await next(0)).toContain(boards[0]);
    // The first thing the other two hear of is the later board, their own.
    expect(await next(1)).toContain(boards[1]);
    expect(await next(2)).toContain(boards[1]);
    events.closeAll();
    for (const reader of readers) await readToEnd(reader);
    await streamsClosed(events);
  });
});

describe("losing access", () => {
  const ends: [string, (world: World) => Promise<unknown>][] = [
    [
      "being removed",
      async ({ db, events, second, robin, sky }) => {
        await removeWorkspaceMember(db, { workspaceId: second, userId: sky.id }, { actorId: robin.id });
        events.invalidateMember(second, sky.id);
      },
    ],
    [
      "an archived workspace",
      async ({ db, events, second, robin }) => {
        await setWorkspaceArchived(db, second, true, { actorId: robin.id });
        events.invalidateWorkspace(second);
      },
    ],
  ];
  it.each(ends)(
    "through %s stops keys, pages and open streams, alike over REST and MCP",
    async (_name, end) => {
      const world = await setup();
      const { cookies, request, events } = world;
      const key = await newKey(world, cookies.sky);
      expect(await keyAnswers(world, key)).toEqual(works);
      await streamsClosed(events);
      const others = await openStream(world, { Cookie: cookies.kim });
      const gone = [
        await openStream(world, { Cookie: cookies.sky }),
        await openStream(world, { Authorization: `Bearer ${key}` }),
      ];
      await end(world);
      for (const reader of gone) await readToEnd(reader);
      expect(events.size).toBe(1);

      const refused = await keyAnswers(world, key);
      const unknown = await keyAnswers(world, "tb_nothing");
      expect(refused).toEqual(unknown);
      expect(refused.status).toEqual([401, 401, 401]);
      const page = await request(cookies.sky, "/boards");
      expect([page.status, await json(page)]).toEqual([
        404,
        { error: { code: "not_found", message: "Workspace not found" } },
      ]);
      expect((await request(cookies.sky, "/events")).status).toBe(404);
      // The account itself is untouched, and its own pages work.
      const me = await json<{ user: unknown }>(await request(cookies.sky, "/auth/me"));
      expect(me.user).toMatchObject({ username: "sky", serverRole: "member" });
      const renamed = await request(cookies.sky, "/auth/username", "POST", {
        current: PASSWORD,
        username: "sky2",
      });
      expect(renamed.status).toBe(200);
      expect((await request(cookies.sky, "/auth/logout", "POST")).status).toBe(204);
      await others.cancel();
      await streamsClosed(events);
    },
  );

  it("in one workspace leaves the same person's key and stream in another alone", async () => {
    const world = await setup();
    const { db, events, app, first, second, robin, kim, join, cookies } = world;
    expect((await join(second, robin.id, kim.id)).status).toBe(200);
    const inSecond = await createApiToken(db, { userId: kim.id, workspaceId: second }, "agent", new Date());
    const inFirst = await newKey(world, cookies.kim);
    const keep = await openStream(world, { Authorization: `Bearer ${inFirst}` });
    const gone = await openStream(world, { Authorization: `Bearer ${inSecond.token}` });
    await removeWorkspaceMember(db, { workspaceId: second, userId: kim.id }, { actorId: robin.id });
    events.invalidateMember(second, kim.id);
    await readToEnd(gone);
    expect(events.size).toBe(1);
    const boards = await app.request("/api/v1/boards", { headers: { Authorization: `Bearer ${inFirst}` } });
    expect(boards.status).toBe(200);
    expect(first).not.toBe(second);
    await keep.cancel();
    await streamsClosed(events);
  });

  it("is noticed by a stream's own check, should nobody tell it", async () => {
    const world = await setup();
    const { activeRoleIn, isApiTokenActive, listApiTokens } = await import("@taskboard/platform");
    const { db, cookies, second, robin, sky } = world;
    await newKey(world, cookies.sky);
    const [key] = await listApiTokens(db, { userId: sky.id, workspaceId: second });
    const state = async () => [
      await activeRoleIn(db, second, sky.id),
      await isApiTokenActive(db, { workspaceId: second, id: String(key?.id) }),
    ];
    expect(await state()).toEqual(["member", true]);
    await setWorkspaceArchived(db, second, true, { actorId: robin.id });
    expect(await state()).toEqual([null, false]);
    await setWorkspaceArchived(db, second, false, { actorId: robin.id });
    await updateUserAdmin(db, sky.id, { disabled: true }, { actorId: world.alex.id });
    expect(await state()).toEqual([null, false]);
  });
});

describe("a link used while signed in", () => {
  it("adds the workspace to the account and keeps the session", async () => {
    const { app, cookies, request, join, first, second, alex, robin, kim, db } = await setup();
    const again = await join(first, alex.id, kim.id);
    expect([again.status, await json(again)]).toEqual([
      409,
      { error: { code: "conflict", message: "You are already in this workspace" } },
    ]);
    expect((await join(second, robin.id, kim.id, "admin")).status).toBe(200);
    expect((await request(cookies.kim, "/auth/me")).status).toBe(200);
    const people = await json<{ username: string; role: string }[]>(await request(cookies.robin, "/users"));
    expect(people.find((user) => user.username === "kim")).toMatchObject({ role: "admin" });

    const link = await createInvite(db, { workspaceId: second, role: "member" }, new Date(), {
      actorId: robin.id,
    });
    const signedOut = await app.request("/api/v1/auth/link/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ token: link.token, join: true }),
    });
    expect(signedOut.status).toBe(401);
  });
});

describe("reserved addresses", () => {
  /** The first part of an address when a workspace could have it as its own. */
  const topOf = (path: string) => /^\/([a-z0-9-]+)(?:\/|$)/.exec(path)?.[1];

  it("cover everything the server and the web app answer at the top", async () => {
    const { db } = await setupApp();
    const app = await createApp({ db: db as Db, events: new EventHub() });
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
