import { LoginThrottle } from "@taskboard/core";
import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp, TEST_USER } from "./test-util";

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
    const body = await json<{ user: { username: string } }>(res);
    expect(body.user.username).toBe(TEST_USER.username);

    const me = await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    const meBody = await json<{ user: { username: string }; token: null }>(me);
    expect(meBody.user.username).toBe(TEST_USER.username);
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

    const created = await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "agent" }));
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

    const board = await app.request("/api/v1/boards", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Agent board" }),
    });
    expect(board.status).toBe(201);
  });

  it("rejects a revoked bearer token with 401", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const created = await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "agent" }));
    const { token, record } = await json<{ token: string; record: { id: string } }>(created);

    const revoked = await app.request(`/api/v1/tokens/${record.id}`, sessionInit(cookie, "DELETE"));
    expect(revoked.status).toBe(204);

    const res = await app.request("/api/v1/boards", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
    const body = await json<{ error: { code: string } }>(res);
    expect(body.error.code).toBe("unauthorized");
  });

  it("requires X-Taskboard on cookie-authenticated writes and login, and JSON content type on JSON bodies", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const blockedLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(TEST_USER),
    });
    expect(blockedLogin.status).toBe(403);
    expect((await json<{ error: { code: string } }>(blockedLogin)).error.code).toBe("csrf_failed");

    const wrongType = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "text/plain", "X-Taskboard": "1" },
      body: JSON.stringify(TEST_USER),
    });
    expect(wrongType.status).toBe(415);

    const blocked = await app.request(
      "/api/v1/boards",
      sessionInit(cookie, "POST", { name: "Blocked" }, { csrf: false }),
    );
    expect(blocked.status).toBe(403);
    const body = await json<{ error: { code: string } }>(blocked);
    expect(body.error.code).toBe("csrf_failed");

    const allowed = await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: "Allowed" }));
    expect(allowed.status).toBe(201);

    const read = await app.request("/api/v1/boards", { headers: { Cookie: cookie } });
    expect(read.status).toBe(200);
  });

  it("limits login attempts by username across IPs and locks out parallel bursts without exceeding the max", async () => {
    const { login } = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 3, windowMs: 60_000 }),
      usernameThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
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

    const created = await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "agent" }));
    expect(created.status).toBe(201);
    const { token, record } = await json<{ token: string; record: { id: string } }>(created);

    const createWithToken = await app.request("/api/v1/tokens", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "nested" }),
    });
    expect(createWithToken.status).toBe(403);
    expect((await json<{ error: { code: string } }>(createWithToken)).error.code).toBe("forbidden");

    const listWithToken = await app.request("/api/v1/tokens", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listWithToken.status).toBe(403);
    const patchSettings = await app.request("/api/v1/settings", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Nope" }),
    });
    expect(patchSettings.status).toBe(403);

    const revoked = await app.request(`/api/v1/tokens/${record.id}`, sessionInit(cookie, "DELETE"));
    expect(revoked.status).toBe(204);
    const missing = await app.request(`/api/v1/tokens/${record.id}`, sessionInit(cookie, "DELETE"));
    expect(missing.status).toBe(404);

    const active = await json<{ id: string }[]>(
      await app.request("/api/v1/tokens", { headers: { Cookie: cookie } }),
    );
    expect(active).toEqual([]);
    const all = await json<{ id: string }[]>(
      await app.request("/api/v1/tokens?includeRevoked=true", { headers: { Cookie: cookie } }),
    );
    expect(all.map((item) => item.id)).toEqual([record.id]);
  });
});
