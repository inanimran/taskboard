import * as schema from "@taskboard/database/schema";
import { LoginThrottle } from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import {
  addAccount,
  json,
  linkRequest,
  type NewLink,
  readToEnd,
  sessionInit,
  setupApp,
  streamsClosed,
  TEST_USER,
} from "./test-util";

type App = Awaited<ReturnType<typeof setupApp>>["app"];

async function signIn(app: App, username: string, password: string) {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
    body: JSON.stringify({ username, password }),
  });
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { res, cookie: setCookie.split(";")[0] ?? "" };
}

async function createToken(app: App, cookie: string, name: string) {
  const res = await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name }));
  expect(res.status).toBe(201);
  return await json<{ token: string; record: { id: string; name: string } }>(res);
}

async function openStream(app: App, headers: Record<string, string>) {
  const res = await app.request("/api/v1/workspaces/main/events", { headers });
  expect(res.status).toBe(200);
  const reader = res.body?.getReader();
  if (!reader) throw new Error("expected an SSE stream body");
  return reader;
}

async function publicLink(app: App, token: string) {
  return await app.request("/api/v1/auth/link", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
    body: JSON.stringify({ token }),
  });
}

async function acceptLink(app: App, body: Record<string, unknown>) {
  return await app.request("/api/v1/auth/link/accept", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
    body: JSON.stringify(body),
  });
}

function linkTokenOfPath(path: string): string {
  const hash = path.indexOf("#");
  if (hash === -1) throw new Error("link path has no token");
  return path.slice(hash + 1);
}

async function createLink(app: App, cookie: string, link: NewLink) {
  const [path, body] = linkRequest(link);
  const res = await app.request(path, sessionInit(cookie, "POST", body));
  expect(res.status).toBe(201);
  const created = await json<{ link: { id: string }; path: string }>(res);
  return { id: created.link.id, token: linkTokenOfPath(created.path), created };
}

describe("users", () => {
  it("creates, updates, disables and enables accounts, closing sessions, keys and streams", async () => {
    const { app, events, login } = await setupApp();
    const { cookie: adminCookie } = await login();
    const userEvents: unknown[] = [];
    const unsubscribe = events.subscribe((event) => {
      if (!("type" in event) && event.entity === "user") userEvents.push(event);
    });

    const createdRes = await app.request(
      "/api/v1/server/accounts",
      sessionInit(adminCookie, "POST", {
        username: "Blair",
        email: "Blair@Example.com",
        password: "blair password",
        workspace: "main",
        role: "member",
      }),
    );
    expect(createdRes.status).toBe(201);
    const created = await json<{
      id: string;
      username: string;
      email: string;
      role: string;
      disabled: boolean;
    }>(createdRes);
    expect(created).toMatchObject({
      username: "blair",
      email: "blair@example.com",
      serverRole: "member",
      disabled: false,
    });

    const { cookie: blairCookie } = await signIn(app, "blair@example.com", "blair password");
    expect(blairCookie).toContain("tb_session=");
    const me = await json<{ user: { email: string; role: string } }>(
      await app.request("/api/v1/auth/me", { headers: { Cookie: blairCookie } }),
    );
    expect(me.user).toMatchObject({ email: "blair@example.com", serverRole: "member" });

    const { token: blairToken, record: blairTokenRecord } = await createToken(app, blairCookie, "blair-key");
    const resetLink = await createLink(app, adminCookie, { kind: "reset", userId: created.id });
    const sessionStream = await openStream(app, { Cookie: blairCookie });
    const tokenStream = await openStream(app, { Authorization: `Bearer ${blairToken}` });

    const disabledRes = await app.request(
      `/api/v1/server/accounts/${created.id}`,
      sessionInit(adminCookie, "PATCH", { disabled: true }),
    );
    expect(disabledRes.status).toBe(200);
    expect((await json<{ disabled: boolean }>(disabledRes)).disabled).toBe(true);
    await readToEnd(sessionStream);
    await readToEnd(tokenStream);
    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: blairCookie } })).status).toBe(401);
    expect(
      (
        await app.request("/api/v1/workspaces/main/boards", {
          headers: { Authorization: `Bearer ${blairToken}` },
        })
      ).status,
    ).toBe(401);

    const wrong = await signIn(app, "blair", "wrong password");
    expect(wrong.res.status).toBe(401);
    const wrongBody = await json(wrong.res);
    for (const attempt of [
      await signIn(app, "blair", "blair password"),
      await signIn(app, "blair@example.com", "blair password"),
    ]) {
      expect(attempt.res.status).toBe(401);
      expect(await json(attempt.res)).toEqual(wrongBody);
    }
    expect((await publicLink(app, resetLink.token)).status).toBe(400);

    const allTokens = await json<Array<{ id: string; userId: string; revokedAt: string | null }>>(
      await app.request("/api/v1/workspaces/main/tokens?all=true", { headers: { Cookie: adminCookie } }),
    );
    expect(allTokens.find((item) => item.id === blairTokenRecord.id)?.revokedAt).toBeNull();

    const enabledRes = await app.request(
      `/api/v1/server/accounts/${created.id}`,
      sessionInit(adminCookie, "PATCH", { disabled: false }),
    );
    expect(enabledRes.status).toBe(200);
    expect(
      (
        await app.request("/api/v1/workspaces/main/boards", {
          headers: { Authorization: `Bearer ${blairToken}` },
        })
      ).status,
    ).toBe(200);
    expect((await signIn(app, "blair@example.com", "blair password")).res.status).toBe(200);
    expect((await publicLink(app, resetLink.token)).status).toBe(400);

    const updatedRes = await app.request(
      `/api/v1/server/accounts/${created.id}`,
      sessionInit(adminCookie, "PATCH", { username: "Casey", email: "casey@example.com" }),
    );
    expect(updatedRes.status).toBe(200);
    expect(await json(updatedRes)).toMatchObject({ username: "casey", email: "casey@example.com" });
    expect((await signIn(app, "casey@example.com", "blair password")).res.status).toBe(200);

    const { cookie: caseyCookie } = await signIn(app, "casey", "blair password");
    const caseyToken = (await createToken(app, caseyCookie, "casey-key")).token;
    const caseyReset = await createLink(app, adminCookie, { kind: "reset", userId: created.id });
    const caseyStream = await openStream(app, { Cookie: caseyCookie });
    const passwordRes = await app.request(
      `/api/v1/server/accounts/${created.id}/password`,
      sessionInit(adminCookie, "POST", { password: "new blair password" }),
    );
    expect(passwordRes.status).toBe(200);
    await readToEnd(caseyStream);
    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: caseyCookie } })).status).toBe(401);
    expect((await signIn(app, "casey", "blair password")).res.status).toBe(401);
    expect((await signIn(app, "casey@example.com", "new blair password")).res.status).toBe(200);
    expect((await publicLink(app, caseyReset.token)).status).toBe(400);
    expect(
      (
        await app.request("/api/v1/workspaces/main/boards", {
          headers: { Authorization: `Bearer ${caseyToken}` },
        })
      ).status,
    ).toBe(200);

    expect(userEvents.length).toBeGreaterThan(0);
    for (const event of userEvents) {
      expect(event).toMatchObject({ entity: "user", id: expect.any(String), action: expect.any(String) });
      const text = JSON.stringify(event);
      expect(text).not.toContain("blair@example.com");
      expect(text).not.toContain("casey@example.com");
      expect(text).not.toContain("blair password");
    }
    unsubscribe();
    await streamsClosed(events);
  }, 30_000);
});

it("returns disabledAt and activity to managers and keeps activity through disable and password reset", async () => {
  const { app, db, login } = await setupApp();
  const { cookie: ownerCookie } = await login();
  const createdRes = await app.request(
    "/api/v1/server/accounts",
    sessionInit(ownerCookie, "POST", {
      username: "blair",
      email: "blair@example.com",
      password: "blair password",
      workspace: "main",
      role: "member",
    }),
  );
  expect(createdRes.status).toBe(201);
  const blair = await json<{ id: string }>(createdRes);
  const { cookie: blairCookie } = await signIn(app, "blair", "blair password");
  expect((await app.request("/api/v1/auth/me", { headers: { Cookie: blairCookie } })).status).toBe(200);

  // Last activity comes from users.last_active_at, not from the latest session or key timestamp.
  const activity = "2001-01-01T00:00:00.000Z";
  await db.update(schema.users).set({ lastActiveAt: activity });
  const before = await json<Array<Record<string, unknown>>>(
    await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: ownerCookie } }),
  );
  const beforeBlair = before.find((user) => user.id === blair.id);
  expect(beforeBlair).toMatchObject({ disabled: false, disabledAt: null, lastActivityAt: activity });

  const disabledRes = await app.request(
    `/api/v1/server/accounts/${blair.id}`,
    sessionInit(ownerCookie, "PATCH", { disabled: true }),
  );
  expect(disabledRes.status).toBe(200);
  const disabled = await json<Record<string, unknown>>(disabledRes);
  expect(typeof disabled.disabledAt).toBe("string");
  expect(disabled.lastActivityAt).toBe(activity);

  const passwordRes = await app.request(
    `/api/v1/server/accounts/${blair.id}/password`,
    sessionInit(ownerCookie, "POST", { password: "new blair password" }),
  );
  expect(passwordRes.status).toBe(200);
  const afterPassword = await json<Record<string, unknown>>(passwordRes);
  expect(afterPassword.disabledAt).toBe(disabled.disabledAt);
  expect(afterPassword.lastActivityAt).toBe(activity);

  const listed = await json<Array<Record<string, unknown>>>(
    await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: ownerCookie } }),
  );
  const after = listed.find((user) => user.id === blair.id);
  expect(after).toMatchObject({ disabled: true, disabledAt: disabled.disabledAt });
  expect(after?.lastActivityAt).toBe(activity);

  const publicRes = await app.request("/api/v1/workspaces/main/members", {
    headers: { Cookie: blairCookie },
  });
  expect(publicRes.status).toBe(401);
});

describe("somebody who left with open tasks", () => {
  it("is marked for everybody in the workspace, but only its managers see how many", async () => {
    const { app, login } = await setupApp();
    const { cookie: owner } = await login();
    const make = async (username: string) => {
      const input = {
        username,
        email: `${username}@example.com`,
        password: "some password",
        workspace: "main",
      };
      const res = await app.request("/api/v1/server/accounts", sessionInit(owner, "POST", input));
      expect(res.status).toBe(201);
      return await json<{ id: string; serverRole: string }>(res);
    };
    const [gone] = [await make("gone"), await make("stays")];
    expect(gone.serverRole).toBe("member");
    const at = (path: string) => `/api/v1/workspaces/main${path}`;
    const board = await json<{ id: string }>(
      await app.request(at("/boards"), sessionInit(owner, "POST", { name: "Work", key: "WRK" })),
    );
    const task = { boardId: board.id, title: "Theirs", assigneeId: gone.id };
    expect((await app.request(at("/tasks"), sessionInit(owner, "POST", task))).status).toBe(201);
    expect((await app.request(at(`/members/${gone.id}`), sessionInit(owner, "DELETE"))).status).toBe(204);

    const seenBy = async (cookie: string) =>
      (await json<{ id: string }[]>(await app.request(at("/members"), sessionInit(cookie, "GET")))).find(
        ({ id }) => id === gone.id,
      );
    const former = { id: gone.id, username: "gone", disabled: true, former: true };
    expect(await seenBy(owner)).toEqual({ ...former, openTasks: 1 });
    const { cookie: member } = await signIn(app, "stays", "some password");
    expect(await seenBy(member)).toEqual(former);
  });
});

describe("user links API", () => {
  it("creates and lists open links without tokens, and the public endpoint needs the header", async () => {
    const { app, login } = await setupApp({ trustProxy: 1 });
    const { cookie } = await login();
    const createdRes = await app.request(
      "/api/v1/workspaces/main/invites",
      sessionInit(cookie, "POST", { role: "member" }),
    );
    expect(createdRes.status).toBe(201);
    const created = await json<{ link: Record<string, unknown>; path: string }>(createdRes);
    expect(Object.keys(created).sort()).toEqual(["link", "path"]);
    const token = linkTokenOfPath(created.path);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(created.path).toBe(`/link#${token}`);
    expect(created.link).toMatchObject({ role: "member" });
    expect(created.link).not.toHaveProperty("tokenHash");
    const createdId = created.link.id as string;

    const listedRes = await app.request("/api/v1/workspaces/main/invites", { headers: { Cookie: cookie } });
    expect(listedRes.status).toBe(200);
    const listed = await json<Array<Record<string, unknown>>>(listedRes);
    expect(listed.map((item) => item.id)).toEqual([createdId]);
    expect(listed[0]).toEqual(created.link);
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed[0]).not.toHaveProperty("tokenHash");

    const missingHeader = await app.request("/api/v1/auth/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(missingHeader.status).toBe(403);
    expect(await json(missingHeader)).toMatchObject({ error: { code: "csrf_failed" } });

    const inspect = await publicLink(app, token);
    expect(inspect.status).toBe(200);
    expect(inspect.headers.get("cache-control")).toBe("no-store");
    expect(await json(inspect)).toEqual({
      kind: "invite",
      workspaceId: expect.any(String),
      workspaceName: "Workspace",
      archived: false,
      role: "member",
    });

    const revoked = await app.request(
      `/api/v1/workspaces/main/invites/${createdId}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(revoked.status).toBe(204);
    expect(
      await json<unknown[]>(
        await app.request("/api/v1/workspaces/main/invites", { headers: { Cookie: cookie } }),
      ),
    ).toEqual([]);
  });

  it("gives one error for unknown, expired, revoked and used links and throttles per IP", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const throttle = new LoginThrottle({ maxAttempts: 50, windowMs: 60_000 });
    const { app, login } = await setupApp({ trustProxy: 1, throttle, now: () => now });
    const { cookie } = await login();
    const makeLink = async () => await createLink(app, cookie, { kind: "invite", role: "member" });
    const expired = await makeLink();
    const revoked = await makeLink();
    await app.request(`/api/v1/workspaces/main/invites/${revoked.id}`, sessionInit(cookie, "DELETE"));
    const used = await makeLink();
    const accepted = await acceptLink(app, {
      token: used.token,
      username: "blair",
      email: "blair@example.com",
      password: "correct horse",
    });
    expect(accepted.status).toBe(200);
    now = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);

    const bodies: unknown[] = [];
    for (const token of ["unknown-token", expired.token, revoked.token, used.token]) {
      const res = await publicLink(app, token);
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
      bodies.push(await json(res));
    }
    for (const body of bodies) expect(body).toEqual(bodies[0]);

    const throttledApp = await setupApp({
      trustProxy: 1,
      linkThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    const ip = (value: string) => ({ "X-Forwarded-For": value });
    const call = (value: string, address: string) =>
      throttledApp.app.request("/api/v1/auth/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          ...ip(address),
        },
        body: JSON.stringify({ token: value }),
      });
    expect((await call("bad", "198.51.100.1")).status).toBe(400);
    expect((await call("bad", "198.51.100.1")).status).toBe(400);
    expect((await call("bad", "198.51.100.1")).status).toBe(429);
    expect((await call("bad", "198.51.100.2")).status).toBe(400);
  }, 30_000);

  it("accepts invites once, leaves the link usable after a taken name and signs the new account in", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const link = await createLink(app, cookie, { kind: "invite", role: "admin" });
    const taken = await acceptLink(app, {
      token: link.token,
      username: TEST_USER.username,
      email: "taken@example.com",
      password: "correct horse",
    });
    expect(taken.status).toBe(409);
    expect(await json(taken)).toMatchObject({
      error: {
        message: "That username or email can't be used. If you already have an account, sign in instead.",
      },
    });
    expect(await json(await publicLink(app, link.token))).toEqual({
      kind: "invite",
      workspaceId: expect.any(String),
      workspaceName: "Workspace",
      archived: false,
      role: "admin",
    });

    const raced = await Promise.all([
      acceptLink(app, {
        token: link.token,
        username: "first",
        email: "first@example.com",
        password: "correct horse",
      }),
      acceptLink(app, {
        token: link.token,
        username: "second",
        email: "second@example.com",
        password: "correct horse",
      }),
    ]);
    expect(raced.map((res) => res.status).sort()).toEqual([200, 400]);
    const winner = raced.find((res) => res.status === 200);
    if (!winner) throw new Error("expected one winner");
    const accepted = await json<{
      user: { username: string; email: string; serverRole: string };
      workspaces: { slug: string; role: string }[];
    }>(winner);
    expect(accepted.user.serverRole).toBe("member");
    expect(accepted.workspaces).toMatchObject([{ slug: "main", role: "admin" }]);
    expect(["first", "second"]).toContain(accepted.user.username);
    const sessionCookie = (winner.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(sessionCookie).toContain("tb_session=");
    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: sessionCookie } })).status).toBe(200);

    const accounts = await json<Array<{ username: string }>>(
      await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: cookie } }),
    );
    expect(
      accounts.map((account) => account.username).filter((name) => ["first", "second"].includes(name)),
    ).toHaveLength(1);
    const usedAgain = await publicLink(app, link.token);
    expect(usedAgain.status).toBe(400);
  });

  it("inspects and accepts reset links, ending sessions and revoking the other reset links", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { app, db, events, login } = await setupApp({ now: () => now });
    const blair = await addAccount(db, "blair", "blair password");
    const { cookie: adminCookie } = await login();
    const { cookie: blairCookie } = await signIn(app, "blair", "blair password");
    const stream = await openStream(app, { Cookie: blairCookie });

    const first = await createLink(app, adminCookie, { kind: "reset", userId: blair.id });
    const second = await createLink(app, adminCookie, { kind: "reset", userId: blair.id });
    const inspected = await publicLink(app, first.token);
    expect(await json(inspected)).toEqual({ kind: "reset", username: "blair" });

    now = new Date(now.getTime() + 1_000);
    const accepted = await acceptLink(app, { token: first.token, password: "new blair password" });
    expect(accepted.status).toBe(200);
    const acceptedBody = await json<{ user: { username: string; email: string } }>(accepted);
    expect(acceptedBody.user).toMatchObject({ username: "blair", email: "blair@example.com" });
    const newCookie = (accepted.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await readToEnd(stream);
    await streamsClosed(events);
    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: blairCookie } })).status).toBe(401);
    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: newCookie } })).status).toBe(200);
    expect((await signIn(app, "blair", "blair password")).res.status).toBe(401);
    expect((await signIn(app, "blair@example.com", "new blair password")).res.status).toBe(200);
    expect((await publicLink(app, first.token)).status).toBe(400);
    expect((await publicLink(app, second.token)).status).toBe(400);
  });

  it("keeps the current session when sign-in or link accept fails", async () => {
    const { app, db } = await setupApp();
    const { cookie: oldCookie } = await signIn(app, TEST_USER.username, TEST_USER.password);
    const stillSignedIn = async () =>
      expect((await app.request("/api/v1/auth/me", { headers: { Cookie: oldCookie } })).status).toBe(200);

    const badLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1", Cookie: oldCookie },
      body: JSON.stringify({ username: TEST_USER.username, password: "wrong password" }),
    });
    expect(badLogin.status).toBe(401);
    await stillSignedIn();

    const invite = await createLink(app, oldCookie, { kind: "invite", role: "member" });
    const failedInvite = await app.request("/api/v1/auth/link/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1", Cookie: oldCookie },
      body: JSON.stringify({
        token: invite.token,
        username: TEST_USER.username,
        email: "taken@example.com",
        password: "correct horse",
      }),
    });
    expect(failedInvite.status).toBe(409);
    await stillSignedIn();

    const blair = await addAccount(db, "blair", "blair password");
    const reset = await createLink(app, oldCookie, { kind: "reset", userId: blair.id });
    const failedReset = await app.request("/api/v1/auth/link/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1", Cookie: oldCookie },
      body: JSON.stringify({ token: reset.token, password: "short" }),
    });
    expect(failedReset.status).toBe(400);
    await stillSignedIn();
  });

  it("revokes open links made by a demoted admin", async () => {
    const { app, login } = await setupApp();
    const { cookie: adminCookie } = await login();
    const dana = await json<{ id: string }>(
      await app.request(
        "/api/v1/server/accounts",
        sessionInit(adminCookie, "POST", {
          username: "dana",
          email: "dana@example.com",
          password: "dana password",
          workspace: "main",
          role: "admin",
        }),
      ),
    );
    const { cookie: danaCookie } = await signIn(app, "dana", "dana password");
    const link = await createLink(app, danaCookie, { kind: "invite", role: "member" });
    expect((await publicLink(app, link.token)).status).toBe(200);
    expect(
      (
        await app.request(
          `/api/v1/workspaces/main/members/${dana.id}`,
          sessionInit(adminCookie, "PATCH", { role: "member" }),
        )
      ).status,
    ).toBe(200);
    expect((await publicLink(app, link.token)).status).toBe(400);
  });

  it("does not spend the IP link throttle on form mistakes for a valid link", async () => {
    const linkThrottle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { app, login } = await setupApp({ trustProxy: 1, linkThrottle });
    const { cookie } = await login();
    const link = await createLink(app, cookie, { kind: "invite", role: "member" });
    const accept = (password: string, token = link.token) =>
      app.request("/api/v1/auth/link/accept", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Forwarded-For": "198.51.100.30",
          ...(token === link.token ? {} : {}),
        },
        body: JSON.stringify({
          token,
          username: "newbie",
          email: "newbie@example.com",
          password,
        }),
      });
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await accept("short");
      expect(res.status, `form mistake ${attempt}`).toBe(400);
    }
    const accepted = await accept("correct horse");
    expect(accepted.status).toBe(200);
  });

  it("limits taken-name attempts per valid link without touching the IP throttle", async () => {
    const linkFormThrottle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const linkThrottle = new LoginThrottle({ maxAttempts: 20, windowMs: 60_000 });
    const { app, login } = await setupApp({ trustProxy: 1, linkFormThrottle, linkThrottle });
    const { cookie } = await login();
    const first = await createLink(app, cookie, { kind: "invite", role: "member" });
    const second = await createLink(app, cookie, { kind: "invite", role: "member" });
    const attempt = (token: string, username: string) =>
      app.request("/api/v1/auth/link/accept", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Forwarded-For": "198.51.100.31",
        },
        body: JSON.stringify({
          token,
          username,
          email: `${username}@example.com`,
          password: "correct horse",
        }),
      });
    for (let attemptIndex = 0; attemptIndex < 2; attemptIndex++) {
      const res = await attempt(first.token, TEST_USER.username);
      expect(res.status, `taken name ${attemptIndex}`).toBe(409);
    }
    const limited = await attempt(first.token, TEST_USER.username);
    expect(limited.status).toBe(429);
    expect(await publicLink(app, first.token)).toEqual(expect.anything());
    const otherLink = await attempt(second.token, "other-name");
    expect(otherLink.status).toBe(200);
  });

  it("counts bad link tokens against the IP link throttle", async () => {
    const linkThrottle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { app, login } = await setupApp({ trustProxy: 1, linkThrottle });
    const { cookie } = await login();
    const link = await createLink(app, cookie, { kind: "invite", role: "member" });
    const attempt = (token: string) =>
      app.request("/api/v1/auth/link/accept", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Forwarded-For": "198.51.100.32",
        },
        body: JSON.stringify({
          token,
          username: "newbie",
          email: "newbie@example.com",
          password: "correct horse",
        }),
      });
    expect((await attempt("bad-one")).status).toBe(400);
    expect((await attempt("bad-two")).status).toBe(400);
    expect((await attempt(link.token)).status).toBe(429);
  });

  it("keeps earlier bad link tokens after a success without spending link attempts", async () => {
    const linkThrottle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { app, login } = await setupApp({ trustProxy: 1, linkThrottle });
    const { cookie } = await login();
    const first = await createLink(app, cookie, { kind: "invite", role: "member" });
    const second = await createLink(app, cookie, { kind: "invite", role: "member" });
    const inspect = (token: string, ip: string) =>
      app.request("/api/v1/auth/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify({ token }),
      });
    const accept = (body: Record<string, unknown>, ip: string) =>
      app.request("/api/v1/auth/link/accept", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify(body),
      });

    const inspectIp = "198.51.100.50";
    expect((await inspect("bad-one", inspectIp)).status).toBe(400);
    expect((await inspect(first.token, inspectIp)).status).toBe(200);
    expect((await inspect(first.token, inspectIp)).status).toBe(200);
    expect((await inspect("bad-two", inspectIp)).status).toBe(400);
    expect((await inspect("bad-three", inspectIp)).status).toBe(429);

    const acceptIp = "198.51.100.51";
    expect((await accept({ token: "bad-one" }, acceptIp)).status).toBe(400);
    expect(
      (
        await accept(
          {
            token: first.token,
            username: "invitee1",
            email: "invitee1@example.com",
            password: "correct horse",
          },
          acceptIp,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await accept(
          {
            token: second.token,
            username: "invitee2",
            email: "invitee2@example.com",
            password: "correct horse",
          },
          acceptIp,
        )
      ).status,
    ).toBe(200);
    expect((await accept({ token: "bad-two" }, acceptIp)).status).toBe(400);
    expect((await accept({ token: "bad-three" }, acceptIp)).status).toBe(429);
  });

  it("revokes reset links on promotion and keeps them dead after demotion", async () => {
    const { app, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    const member = await json<{ id: string }>(
      await app.request(
        "/api/v1/server/accounts",
        sessionInit(ownerCookie, "POST", {
          username: "member",
          email: "member@example.com",
          password: "member password",
          workspace: "main",
          role: "member",
        }),
      ),
    );
    const link = await createLink(app, ownerCookie, { kind: "reset", userId: member.id });
    expect((await publicLink(app, link.token)).status).toBe(200);
    expect(
      (
        await app.request(
          `/api/v1/server/accounts/${member.id}`,
          sessionInit(ownerCookie, "PATCH", { serverRole: "admin" }),
        )
      ).status,
    ).toBe(200);
    expect((await publicLink(app, link.token)).status).toBe(400);
    expect(
      (
        await app.request(
          `/api/v1/server/accounts/${member.id}`,
          sessionInit(ownerCookie, "PATCH", { serverRole: "member" }),
        )
      ).status,
    ).toBe(200);
    expect((await publicLink(app, link.token)).status).toBe(400);
    expect(
      (
        await acceptLink(app, {
          token: link.token,
          password: "new member password",
        })
      ).status,
    ).toBe(400);
  });
  describe("account security races", () => {
    it("keeps sign-in throttle failures when a link succeeds", async () => {
      const throttle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
      const linkThrottle = new LoginThrottle({ maxAttempts: 20, windowMs: 60_000 });
      const { app, login } = await setupApp({ trustProxy: 1, throttle, linkThrottle });
      const { cookie } = await login();
      const link = await createLink(app, cookie, { kind: "invite", role: "member" });
      const ip = "198.51.100.7";
      const attempt = (password: string) =>
        app.request("/api/v1/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Taskboard": "1",
            "X-Forwarded-For": ip,
          },
          body: JSON.stringify({ username: TEST_USER.username, password }),
        });
      expect((await attempt("wrong password")).status).toBe(401);
      expect((await attempt("wrong password")).status).toBe(401);
      const inspected = await app.request("/api/v1/auth/link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify({ token: link.token }),
      });
      expect(inspected.status).toBe(200);
      expect((await attempt(TEST_USER.password)).status).toBe(429);
    });

    it("accepts resets against disabling without deadlocks over 30 rounds", async () => {
      const { app, login } = await setupApp({
        linkThrottle: new LoginThrottle({ maxAttempts: 1000, windowMs: 60_000 }),
      });
      const { cookie: adminCookie } = await login();
      const created = await json<{ id: string }>(
        await app.request(
          "/api/v1/server/accounts",
          sessionInit(adminCookie, "POST", {
            username: "blair",
            email: "blair@example.com",
            password: "blair password",
            workspace: "main",
            role: "member",
          }),
        ),
      );
      for (let round = 0; round < 30; round++) {
        const enabled = await app.request(
          `/api/v1/server/accounts/${created.id}`,
          sessionInit(adminCookie, "PATCH", { disabled: false }),
        );
        expect(enabled.status, `enable round ${round}`).toBe(200);
        const link = await createLink(app, adminCookie, { kind: "reset", userId: created.id });
        const [accepted, disabled] = await Promise.all([
          acceptLink(app, { token: link.token, password: `new blair password ${round}` }),
          app.request(
            `/api/v1/server/accounts/${created.id}`,
            sessionInit(adminCookie, "PATCH", { disabled: true }),
          ),
        ]);
        expect(accepted.status, `accept round ${round}`).not.toBe(503);
        expect(disabled.status, `disable round ${round}`).toBe(200);
        expect([200, 400], `accept round ${round}`).toContain(accepted.status);
      }
    }, 60_000);

    it("leaves no usable link after link creation races demotion over 30 rounds", async () => {
      const { app, login } = await setupApp({
        linkThrottle: new LoginThrottle({ maxAttempts: 1000, windowMs: 60_000 }),
      });
      const { cookie: adminCookie } = await login();
      const created = await json<{ id: string }>(
        await app.request(
          "/api/v1/server/accounts",
          sessionInit(adminCookie, "POST", {
            username: "dana",
            email: "dana@example.com",
            password: "dana password",
            workspace: "main",
            role: "admin",
          }),
        ),
      );
      const { cookie: danaCookie } = await signIn(app, "dana", "dana password");
      for (let round = 0; round < 30; round++) {
        const promoted = await app.request(
          `/api/v1/workspaces/main/members/${created.id}`,
          sessionInit(adminCookie, "PATCH", { role: "admin" }),
        );
        expect(promoted.status, `promote round ${round}`).toBe(200);
        const [made, demoted] = await Promise.all([
          app.request("/api/v1/workspaces/main/invites", sessionInit(danaCookie, "POST", { role: "member" })),
          app.request(
            `/api/v1/workspaces/main/members/${created.id}`,
            sessionInit(adminCookie, "PATCH", { role: "member" }),
          ),
        ]);
        expect(demoted.status, `demote round ${round}`).toBe(200);
        expect([201, 403], `create round ${round}`).toContain(made.status);
        if (made.status === 201) {
          const body = await json<{ path: string }>(made);
          const inspected = await publicLink(app, linkTokenOfPath(body.path));
          expect(inspected.status, `link round ${round}`).toBe(400);
        }
      }
    }, 30_000);
  });
});
