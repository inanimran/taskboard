import { LoginThrottle } from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import { addAccount, json, readToEnd, sessionInit, setupApp, setupSetupApp, TEST_USER } from "./test-util";

describe("auth", () => {
  it("logs in with the session cookie and returns the user from /auth/me", async () => {
    const { app, login } = await setupApp();
    const { res, cookie } = await login();

    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("tb_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=2592000");
    const body = await json<{ user: { username: string; email: string; serverRole: string } }>(res);
    expect(body.user).toMatchObject({
      username: TEST_USER.username,
      email: TEST_USER.email,
      serverRole: "owner",
    });

    const me = await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    const meBody = await json<{ user: { username: string; email: string; serverRole: string }; token: null }>(
      me,
    );
    expect(meBody.user).toMatchObject({
      username: TEST_USER.username,
      email: TEST_USER.email,
      serverRole: "owner",
    });
    expect(meBody.token).toBeNull();
  });

  it("rejects a wrong password without setting a cookie", async () => {
    const { login } = await setupApp();
    const { res, cookie } = await login(TEST_USER.username, "wrong password");

    expect(res.status).toBe(401);
    expect(cookie).toBe("");
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = await json<{ error: { code: string } }>(res);
    expect(body.error.code).toBe("invalid_credentials");
  });

  it("locks out repeated failures with 429 and Retry-After", async () => {
    const throttle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { login } = await setupApp({ throttle });

    expect((await login(TEST_USER.username, "wrong password")).res.status).toBe(401);
    expect((await login(TEST_USER.username, "wrong password")).res.status).toBe(401);

    const locked = await login(TEST_USER.username, TEST_USER.password);
    expect(locked.res.status).toBe(429);
    const retryAfter = Number(locked.res.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    const body = await json<{ error: { code: string } }>(locked.res);
    expect(body.error.code).toBe("throttled");
  });

  it("authenticates bearer tokens and allows non-GET without the CSRF header", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "agent" }),
    );
    expect(created.status).toBe(201);
    const { token, record } = await json<{ token: string; record: { id: string; name: string } }>(created);
    expect(token.startsWith("tb_")).toBe(true);
    expect(record.name).toBe("agent");

    const beam = await app.request("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(beam.status).toBe(200);
    const me = await json<{ user: null; token: { name: string } }>(beam);
    expect(me.token.name).toBe("agent");

    const board = await app.request("/api/v1/workspaces/main/boards", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Agent board" }),
    });
    expect(board.status).toBe(201);
  });

  it("rejects a revoked bearer token with 401", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "agent" }),
    );
    const { token, record } = await json<{ token: string; record: { id: string } }>(created);

    const revoked = await app.request(
      `/api/v1/workspaces/main/tokens/${record.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(revoked.status).toBe(204);

    const res = await app.request("/api/v1/workspaces/main/boards", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
    const body = await json<{ error: { code: string } }>(res);
    expect(body.error.code).toBe("unauthorized");
  });

  it("keeps two accounts' API tokens apart and remembers the agent behind a replaced key", async () => {
    const { app, login, db } = await setupApp();
    const { cookie: alexCookie } = await login();
    await addAccount(db, "blair", "blair password");
    const { cookie: blairCookie } = await login("blair", "blair password");

    const alexTokenRes = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(alexCookie, "POST", { name: "helper" }),
    );
    const blairTokenRes = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(blairCookie, "POST", { name: "helper" }),
    );
    expect(alexTokenRes.status).toBe(201);
    expect(blairTokenRes.status).toBe(201);
    const alexToken = await json<{ token: string; record: { id: string } }>(alexTokenRes);
    const blairToken = await json<{ token: string; record: { id: string } }>(blairTokenRes);

    const alexList = await json<{ id: string }[]>(
      await app.request("/api/v1/workspaces/main/tokens", { headers: { Cookie: alexCookie } }),
    );
    const blairList = await json<{ id: string }[]>(
      await app.request("/api/v1/workspaces/main/tokens", { headers: { Cookie: blairCookie } }),
    );
    expect(alexList.map((item) => item.id)).toEqual([alexToken.record.id]);
    expect(blairList.map((item) => item.id)).toEqual([blairToken.record.id]);

    const crossRevoke = await app.request(
      `/api/v1/workspaces/main/tokens/${alexToken.record.id}`,
      sessionInit(blairCookie, "DELETE"),
    );
    expect(crossRevoke.status).toBe(403);
    expect(
      (
        await json<{ id: string }[]>(
          await app.request("/api/v1/workspaces/main/tokens", { headers: { Cookie: blairCookie } }),
        )
      ).map((item) => item.id),
    ).toEqual([blairToken.record.id]);

    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(alexCookie, "POST", { name: "Agent keys" }),
      ),
    );
    const task = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(alexCookie, "POST", { title: "Keyed", boardId: board.id }),
      ),
    );
    const asked = await app.request(`/api/v1/workspaces/main/tasks/${task.identifier}/comments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${alexToken.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Which one?", needsAnswer: true }),
    });
    expect(asked.status).toBe(201);
    const answer = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      sessionInit(alexCookie, "POST", { body: "This one" }),
    );
    expect(answer.status).toBe(201);

    expect(
      (
        await app.request(
          `/api/v1/workspaces/main/tokens/${alexToken.record.id}`,
          sessionInit(alexCookie, "DELETE"),
        )
      ).status,
    ).toBe(204);
    const replacedRes = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(alexCookie, "POST", { name: "helper" }),
    );
    expect(replacedRes.status).toBe(201);
    const replaced = await json<{ token: string }>(replacedRes);

    const answered = await json<{ tasks: { id: string }[] }>(
      await app.request("/api/v1/workspaces/main/tasks?answered=true", {
        headers: { Authorization: `Bearer ${replaced.token}` },
      }),
    );
    expect(answered.tasks.map((item) => item.id)).toEqual([task.id]);
    const otherOwner = await app.request("/api/v1/workspaces/main/tasks?answered=true", {
      headers: { Authorization: `Bearer ${blairToken.token}` },
    });
    expect((await json<{ tasks: unknown[] }>(otherOwner)).tasks).toEqual([]);
  });

  it("signs in by username or email", async () => {
    const { login } = await setupApp();
    const byEmail = await login("ALEX@example.com", TEST_USER.password);
    expect(byEmail.res.status).toBe(200);
    expect((await json<{ user: { username: string; email: string } }>(byEmail.res)).user).toMatchObject({
      username: TEST_USER.username,
      email: TEST_USER.email,
    });
  });

  it("keys login throttles by canonical IP forms", async () => {
    const mapped = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    expect(
      (
        await mapped.login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": "::ffff:198.51.100.10",
        })
      ).res.status,
    ).toBe(401);
    expect(
      (
        await mapped.login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": "::ffff:198.51.100.10",
        })
      ).res.status,
    ).toBe(401);
    expect(
      (
        await mapped.login(TEST_USER.username, TEST_USER.password, {
          "X-Forwarded-For": "198.51.100.10",
        })
      ).res.status,
    ).toBe(429);

    const ipv6 = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    expect(
      (
        await ipv6.login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": "2001:DB8:1:2::1",
        })
      ).res.status,
    ).toBe(401);
    expect(
      (
        await ipv6.login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": "2001:db8:1:2::2",
        })
      ).res.status,
    ).toBe(401);
    expect(
      (
        await ipv6.login(TEST_USER.username, TEST_USER.password, {
          "X-Forwarded-For": "2001:0db8:0001:0002:ffff:ffff:ffff:ffff",
        })
      ).res.status,
    ).toBe(429);
    expect(
      (
        await ipv6.login(TEST_USER.username, TEST_USER.password, {
          "X-Forwarded-For": "2001:db8:1:3::1",
        })
      ).res.status,
    ).toBe(200);
  });

  it("requires X-Taskboard on cookie-authenticated writes and login, and JSON content type on JSON bodies", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const blockedLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: TEST_USER.username, password: TEST_USER.password }),
    });
    expect(blockedLogin.status).toBe(403);
    expect((await json<{ error: { code: string } }>(blockedLogin)).error.code).toBe("csrf_failed");

    const wrongType = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-Taskboard": "1" },
      body: JSON.stringify({ username: TEST_USER.username, password: TEST_USER.password }),
    });
    expect(wrongType.status).toBe(415);

    const blocked = await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(cookie, "POST", { name: "Blocked" }, { csrf: false }),
    );
    expect(blocked.status).toBe(403);
    const body = await json<{ error: { code: string } }>(blocked);
    expect(body.error.code).toBe("csrf_failed");

    const allowed = await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(cookie, "POST", { name: "Allowed" }),
    );
    expect(allowed.status).toBe(201);

    const read = await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: cookie } });
    expect(read.status).toBe(200);
  });

  it("limits login attempts by username across IPs and locks out parallel bursts without exceeding the max", async () => {
    const { login } = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 3, windowMs: 60_000 }),
      nameThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });

    expect((await login("Alex", "wrong password", { "X-Forwarded-For": "198.51.100.1" })).res.status).toBe(
      401,
    );
    expect((await login("alex", "wrong password", { "X-Forwarded-For": "198.51.100.2" })).res.status).toBe(
      401,
    );
    // A different IP for the same username is still locked out by the username throttle.
    const locked = await login(TEST_USER.username, TEST_USER.password, {
      "X-Forwarded-For": "198.51.100.3",
    });
    expect(locked.res.status).toBe(429);

    const burst = await setupApp({
      throttle: new LoginThrottle({ maxAttempts: 3, windowMs: 60_000 }),
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        burst.login(TEST_USER.username, "wrong password", { "X-Forwarded-For": "203.0.113.9" }),
      ),
    );
    const statuses = results.map((item) => item.res.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
  });

  it("limits bad passwords per address and name without locking other accounts or addresses", async () => {
    const { db, login } = await setupApp({ trustProxy: 1 });
    await addAccount(db, "bob", "bob password");
    const same = { "X-Forwarded-For": "198.51.100.10" };
    for (let i = 0; i < 5; i++) {
      expect((await login(TEST_USER.username, "wrong password", same)).res.status).toBe(401);
    }
    expect((await login(TEST_USER.username, TEST_USER.password, same)).res.status).toBe(429);
    expect((await login("bob", "bob password", same)).res.status).toBe(200);
    expect(
      (await login(TEST_USER.username, TEST_USER.password, { "X-Forwarded-For": "198.51.100.11" })).res
        .status,
    ).toBe(200);
  });

  it("answers wrong sign-ins the same whether names exist, belong together or not", async () => {
    // Everything somebody can do who guesses that a username and an email are one person's.
    const guesses = async (login: Awaited<ReturnType<typeof setupApp>>["login"], pair: [string, string]) => {
      const answers: string[] = [];
      const guess = async (name: string, ip: string) => {
        const { res } = await login(name, "wrong password", { "X-Forwarded-For": ip });
        answers.push(`${res.status} ${await res.text()}`);
      };
      for (const name of pair) for (let i = 0; i < 7; i++) await guess(name, "198.51.100.12");
      // And from many addresses, up to the limit for all of them together and past it.
      for (let i = 0; i < 24; i++) await guess(pair[i % 2] ?? "", `198.51.101.${i}`);
      return answers.map((answer) => answer.replace(/\d+ seconds|"retryAfterSeconds":\d+/g, "soon"));
    };
    const opts = {
      trustProxy: 1,
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      nameThrottle: new LoginThrottle({ maxAttempts: 10, windowMs: 60_000 }),
    };
    const known = await setupApp(opts);
    const one = await guesses(known.login, [TEST_USER.username, TEST_USER.email]);
    const none = await guesses(known.login, ["nobody", "nobody@example.com"]);
    expect(one).toEqual(none);
    const statuses = one.map((answer) => answer.slice(0, 3));
    expect(statuses.slice(0, 14).join(" ")).toBe("401 401 401 401 401 429 429 401 401 401 401 401 429 429");
    expect(statuses.slice(14).filter((status) => status === "401")).toHaveLength(10);
  }, 20_000);

  it("does not reset the address count after a successful sign-in to another account", async () => {
    const throttle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { db, login } = await setupApp({ trustProxy: 1, throttle });
    await addAccount(db, "bob", "bob password");
    const ip = { "X-Forwarded-For": "198.51.100.13" };
    expect((await login("bob", "wrong password", ip)).res.status).toBe(401);
    expect((await login(TEST_USER.username, TEST_USER.password, ip)).res.status).toBe(200);
    expect((await login("bob", "wrong password", ip)).res.status).toBe(401);
    expect((await login("bob", "bob password", ip)).res.status).toBe(429);
  });

  it("does not spend the address bucket when a later limiter refuses", async () => {
    const { db, login } = await setupApp({ trustProxy: 1 });
    await addAccount(db, "bob", "bob password");
    const ip = { "X-Forwarded-For": "198.51.100.14" };
    for (let i = 0; i < 94; i++) {
      expect((await login(`nobody-${i}`, "wrong password", ip)).res.status).toBe(401);
    }
    for (let i = 0; i < 5; i++) {
      expect((await login("bob", "wrong password", ip)).res.status).toBe(401);
    }
    expect((await login("bob", "bob password", ip)).res.status).toBe(429);
    expect((await login("nobody-after", "wrong password", ip)).res.status).toBe(401);
  }, 30_000);

  it("gives back address and address+name reservations when the name limiter refuses", async () => {
    const ipA = { "X-Forwarded-For": "198.51.100.60" };
    const ipB = { "X-Forwarded-For": "198.51.100.61" };
    const noAddress = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
      nameThrottle: new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 }),
    });
    expect((await noAddress.login(TEST_USER.username, "wrong password", ipA)).res.status).toBe(401);
    expect((await noAddress.login(TEST_USER.username, "wrong password", ipB)).res.status).toBe(429);
    expect((await noAddress.login("nobody-1", "wrong password", ipB)).res.status).toBe(401);
    expect((await noAddress.login("nobody-2", "wrong password", ipB)).res.status).toBe(401);

    let now = new Date("2026-01-01T00:00:00.000Z");
    const noAccount = await setupApp({
      trustProxy: 1,
      now: () => now,
      addressNameThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
      nameThrottle: new LoginThrottle({ maxAttempts: 1, windowMs: 1_000 }),
    });
    expect((await noAccount.login(TEST_USER.username, "wrong password", ipA)).res.status).toBe(401);
    expect((await noAccount.login(TEST_USER.username, "wrong password", ipB)).res.status).toBe(429);
    now = new Date(now.getTime() + 2_000);
    expect((await noAccount.login(TEST_USER.username, "wrong password", ipB)).res.status).toBe(401);
    now = new Date(now.getTime() + 2_000);
    expect((await noAccount.login(TEST_USER.username, "wrong password", ipB)).res.status).toBe(401);
  });

  it("caps parallel guesses by the address+name and name limits", async () => {
    const perAddress = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 1000, windowMs: 60_000 }),
      addressNameThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
      nameThrottle: new LoginThrottle({ maxAttempts: 1000, windowMs: 60_000 }),
    });
    const oneAddress = await Promise.all(
      Array.from({ length: 10 }, () =>
        perAddress.login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": "198.51.100.70",
        }),
      ),
    );
    const oneStatuses = oneAddress.map((item) => item.res.status);
    expect(oneStatuses.filter((status) => status === 401)).toHaveLength(2);
    expect(oneStatuses.filter((status) => status === 429)).toHaveLength(8);

    const perAccount = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 1000, windowMs: 60_000 }),
      addressNameThrottle: new LoginThrottle({ maxAttempts: 1000, windowMs: 60_000 }),
      nameThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    const manyAddresses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        perAccount.login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": `198.51.100.${index + 80}`,
        }),
      ),
    );
    const manyStatuses = manyAddresses.map((item) => item.res.status);
    expect(manyStatuses.filter((status) => status === 401)).toHaveLength(2);
    expect(manyStatuses.filter((status) => status === 429)).toHaveLength(8);
  });

  it("ignores spoofed X-Forwarded-For hops to the left of the trusted proxy hop", async () => {
    const { login } = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });

    for (let i = 0; i < 2; i++) {
      const res = await login(TEST_USER.username, "wrong password", {
        "X-Forwarded-For": `10.0.0.${i + 1}, 203.0.113.5`,
      });
      expect(res.res.status).toBe(401);
    }
    const locked = await login(TEST_USER.username, TEST_USER.password, {
      "X-Forwarded-For": "10.0.0.99, 203.0.113.5",
    });
    expect(locked.res.status).toBe(429);
  });

  it("refuses token management with a bearer token and only lists active tokens by default", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "agent" }),
    );
    expect(created.status).toBe(201);
    const { token, record } = await json<{ token: string; record: { id: string } }>(created);

    const createWithToken = await app.request("/api/v1/workspaces/main/tokens", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "nested" }),
    });
    expect(createWithToken.status).toBe(403);
    expect((await json<{ error: { code: string } }>(createWithToken)).error.code).toBe("forbidden");

    const listWithToken = await app.request("/api/v1/workspaces/main/tokens", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listWithToken.status).toBe(403);
    const patchSettings = await app.request("/api/v1/workspaces/main/settings", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Nope" }),
    });
    expect(patchSettings.status).toBe(403);

    const revoked = await app.request(
      `/api/v1/workspaces/main/tokens/${record.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(revoked.status).toBe(204);
    const missing = await app.request(
      `/api/v1/workspaces/main/tokens/${record.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(missing.status).toBe(404);

    const active = await json<{ id: string }[]>(
      await app.request("/api/v1/workspaces/main/tokens", { headers: { Cookie: cookie } }),
    );
    expect(active).toEqual([]);
    const all = await json<{ id: string }[]>(
      await app.request("/api/v1/workspaces/main/tokens?includeRevoked=true", {
        headers: { Cookie: cookie },
      }),
    );
    expect(all.map((item) => item.id)).toEqual([record.id]);
  });

  it("ends the session on logout, clears the cookie and closes only that session's live updates", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const { cookie: otherCookie } = await login();
    const openStream = async (sessionCookie: string) => {
      const res = await app.request("/api/v1/workspaces/main/events", { headers: { Cookie: sessionCookie } });
      if (!res.body) throw new Error("expected an SSE stream body");
      return res.body.getReader();
    };
    const stream = await openStream(cookie);
    const otherStream = await openStream(otherCookie);

    const res = await app.request("/api/v1/auth/logout", sessionInit(cookie, "POST"));
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toMatch(/^tb_session=;.*Max-Age=0/);
    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } })).status).toBe(401);
    await readToEnd(stream);

    expect((await app.request("/api/v1/auth/me", { headers: { Cookie: otherCookie } })).status).toBe(200);
    await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(otherCookie, "POST", { name: "Still live" }),
    );
    await otherStream.read(); // The greeting sent on connect.
    const update = await otherStream.read();
    expect(new TextDecoder().decode(update.value)).toContain('"entity":"board"');
    await otherStream.cancel();
  });

  it("marks the session cookie Secure when forced or when a trusted proxy reports HTTPS", async () => {
    const https = { "X-Forwarded-Proto": "https" };
    const cases = [
      { opts: { secureCookies: true }, headers: {}, secure: true },
      { opts: { trustProxy: 1 }, headers: https, secure: true },
      { opts: { trustProxy: 1 }, headers: { "X-Forwarded-Proto": "https, http" }, secure: false },
      { opts: {}, headers: https, secure: false },
    ];
    for (const { opts, headers, secure } of cases) {
      const { login } = await setupApp(opts);
      const { res } = await login(TEST_USER.username, TEST_USER.password, headers);
      const setCookie = res.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain("tb_session=");
      expect(/; Secure/.test(setCookie), JSON.stringify({ opts, headers })).toBe(secure);
    }
  });

  it("sets no-store on all auth and token responses", async () => {
    const { app, login } = await setupApp();
    const { res: loginRes, cookie } = await login();
    expect(loginRes.headers.get("cache-control")).toBe("no-store");
    const failedLogin = await login(TEST_USER.username, "wrong password");
    expect(failedLogin.res.headers.get("cache-control")).toBe("no-store");

    const requests = [
      app.request("/api/v1/auth/setup"),
      app.request("/api/v1/auth/me", { headers: { Cookie: cookie } }),
      app.request("/api/v1/auth/me"),
      app.request("/api/v1/workspaces/main/tokens", { headers: { Cookie: cookie } }),
      app.request("/api/v1/workspaces/main/tokens"),
    ];
    for (const res of await Promise.all(requests)) {
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "cache" }),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { record } = await json<{ record: { id: string } }>(created);
    const deleted = await app.request(
      `/api/v1/workspaces/main/tokens/${record.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(deleted.status).toBe(204);
    expect(deleted.headers.get("cache-control")).toBe("no-store");
  });

  it("gives back reserved login attempts when the database fails during verification", async () => {
    const throttle = new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 });
    const { app, login, db } = await setupApp({
      throttle,
      addressNameThrottle: new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 }),
      nameThrottle: new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 }),
    });
    const target = db as unknown as { select: (...args: unknown[]) => unknown };
    const realSelect = target.select.bind(db);
    let selects = 0;
    target.select = (...args: unknown[]) => {
      selects += 1;
      if (selects === 2) throw new Error("database unavailable");
      return realSelect(...args);
    };

    const failed = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ username: TEST_USER.username, password: TEST_USER.password }),
    });
    expect(failed.status).toBe(500);
    expect((await login()).res.status).toBe(200);
  });

  it("keeps earlier failed attempts when a later verification fails on the database", async () => {
    const throttle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { login, db } = await setupApp({ throttle });
    expect((await login(TEST_USER.username, "wrong password")).res.status).toBe(401);

    const target = db as unknown as { select: (...args: unknown[]) => unknown };
    const realSelect = target.select.bind(db);
    let selects = 0;
    target.select = (...args: unknown[]) => {
      selects += 1;
      if (selects === 2) throw new Error("database unavailable");
      return realSelect(...args);
    };

    expect((await login()).res.status).toBe(500);
    expect((await login(TEST_USER.username, "wrong password")).res.status).toBe(401);
    expect((await login()).res.status).toBe(429);
  });
});

type SetupApp = Awaited<ReturnType<typeof setupSetupApp>>["app"];

function postSetup(app: SetupApp, body: unknown, headers: Record<string, string> = {}) {
  return app.request("/api/v1/auth/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Taskboard": "1", ...headers },
    body: JSON.stringify(body),
  });
}

describe("setup mode", () => {
  it("creates the first account with the setup code, sets a session and refuses a second setup", async () => {
    const { app } = await setupSetupApp({ setupCode: "ABCD-EFGH" });

    const initial = await app.request("/api/v1/auth/setup");
    expect(initial.status).toBe(200);
    expect(initial.headers.get("cache-control")).toBe("no-store");
    expect(await json(initial)).toEqual({ needed: true });

    const wrong = await postSetup(app, {
      code: "WXYZ-2345",
      username: "alex",
      email: "alex@example.com",
      password: "correct horse",
    });
    expect(wrong.status).toBe(401);
    expect((await json<{ error: { code: string } }>(wrong)).error.code).toBe("invalid_setup_code");

    const res = await postSetup(app, {
      code: " abcd efgh ",
      username: "Alex",
      email: "Alex@Example.com",
      password: "correct horse",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("tb_session=");
    const body = await json<{ user: { username: string; email: string; serverRole: string } }>(res);
    expect(body.user.username).toBe("alex");
    expect(body.user.email).toBe("alex@example.com");
    expect(body.user.serverRole).toBe("owner");
    expect(body.user).not.toHaveProperty("passwordHash");
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const me = await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    expect((await json<{ user: { username: string } }>(me)).user.username).toBe("alex");
    expect(await json(await app.request("/api/v1/auth/setup"))).toEqual({ needed: false });

    const again = await postSetup(app, {
      code: "wrong",
      username: "other",
      email: "other@example.com",
      password: "another password",
    });
    expect(again.status).toBe(409);
    expect((await json<{ error: { code: string } }>(again)).error.code).toBe("setup_done");
  });

  it("does not use the code up when the username or password is bad", async () => {
    const { app } = await setupSetupApp({ setupCode: "ABCD-EFGH" });

    const badName = await postSetup(app, {
      code: "ABCD-EFGH",
      username: "alex smith",
      email: "alex@example.com",
      password: "correct horse",
    });
    expect(badName.status).toBe(400);
    const shortPassword = await postSetup(app, {
      code: "ABCD-EFGH",
      username: "alex",
      email: "alex@example.com",
      password: "short",
    });
    expect(shortPassword.status).toBe(400);

    const ok = await postSetup(app, {
      code: "ABCD-EFGH",
      username: "alex",
      email: "alex@example.com",
      password: "correct horse",
    });
    expect(ok.status).toBe(200);
  });

  it("throttles by IP and globally across addresses without locking sign-in", async () => {
    const { app } = await setupSetupApp({
      setupCode: "ABCD-EFGH",
      trustProxy: 1,
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      setupThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
      setupCodeThrottle: new LoginThrottle({ maxAttempts: 3, windowMs: 60_000 }),
    });
    const body = {
      code: "WXYZ-2345",
      username: "alex",
      email: "alex@example.com",
      password: "correct horse",
    };
    const ip = (value: string) => ({ "X-Forwarded-For": value });

    expect((await postSetup(app, body, ip("198.51.100.1"))).status).toBe(401);
    expect((await postSetup(app, body, ip("198.51.100.1"))).status).toBe(401);
    const ipLocked = await postSetup(app, body, ip("198.51.100.1"));
    expect(ipLocked.status).toBe(429);
    expect(ipLocked.headers.get("retry-after")).toBe("60");
    expect((await json<{ error: { code: string } }>(ipLocked)).error.code).toBe("throttled");

    expect((await postSetup(app, body, ip("198.51.100.2"))).status).toBe(401);
    const globalLocked = await postSetup(app, body, ip("198.51.100.3"));
    expect(globalLocked.status).toBe(429);

    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ username: "alex", password: "correct horse" }),
    });
    expect(login.status).toBe(401);
  });

  it("answers 401 for other API routes and MCP but keeps healthz", async () => {
    const { app } = await setupSetupApp();
    expect((await app.request("/api/v1/workspaces/main/boards")).status).toBe(401);
    expect(
      (
        await app.request("/api/v1/workspaces/main/boards", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
          body: JSON.stringify({ name: "First" }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
        })
      ).status,
    ).toBe(401);
    expect((await app.request("/healthz")).status).toBe(200);
  });

  it("reports no setup needed when env credentials created the account", async () => {
    const { app, login } = await setupApp();
    expect(await json(await app.request("/api/v1/auth/setup"))).toEqual({ needed: false });
    expect((await login()).res.status).toBe(200);
  });
});
