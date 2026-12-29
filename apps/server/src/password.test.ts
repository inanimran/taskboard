import { LoginThrottle } from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import { addAccount, json, sessionInit, setupApp, TEST_USER } from "./test-util";

const NEW_PASSWORD = "new correct horse";

function withIp(init: RequestInit, ip: string): RequestInit {
  return {
    ...init,
    headers: { ...(init.headers as Record<string, string>), "X-Forwarded-For": ip },
  };
}

describe("password change", () => {
  it("refuses a wrong current password and keeps the session", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const res = await app.request(
      "/api/v1/auth/password",
      sessionInit(cookie, "POST", { current: "wrong password", next: NEW_PASSWORD }),
    );
    expect(res.status).toBe(401);
    const body = await json<{ error: { code: string; message: string } }>(res);
    expect(body.error.code).toBe("invalid_credentials");
    expect(body.error.message).toContain("Current password");
    expect(res.headers.get("set-cookie")).toBeNull();

    const me = await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
  });

  it("rejects a new password shorter than 8 characters", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const res = await app.request(
      "/api/v1/auth/password",
      sessionInit(cookie, "POST", { current: TEST_USER.password, next: "short" }),
    );
    expect(res.status).toBe(400);
    const body = await json<{ error: { code: string } }>(res);
    expect(body.error.code).toBe("invalid");
  });

  it("refuses a bearer token", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "agent" }),
    );
    const { token } = await json<{ token: string }>(created);

    const res = await app.request("/api/v1/auth/password", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ current: TEST_USER.password, next: NEW_PASSWORD }),
    });
    expect(res.status).toBe(403);
  });

  it("changes the password, keeps this browser signed in, and refuses old sessions", async () => {
    const { app, events, login } = await setupApp();
    const { cookie: oldCookie } = await login();
    const { cookie: otherCookie } = await login();

    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(oldCookie, "POST", { name: "agent" }),
    );
    const { token } = await json<{ token: string }>(created);

    let closedStreams = 0;
    events.subscribe((event) => {
      if (
        "type" in event &&
        event.type === "invalidate" &&
        event.auth !== "all" &&
        event.auth.kind === "sessions"
      ) {
        closedStreams += 1;
      }
    });

    const res = await app.request(
      "/api/v1/auth/password",
      sessionInit(oldCookie, "POST", { current: TEST_USER.password, next: NEW_PASSWORD }),
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("tb_session=");
    expect(setCookie).toContain("HttpOnly");
    const newCookie = setCookie.split(";")[0] ?? "";
    expect(newCookie).not.toBe(oldCookie);
    expect(closedStreams).toBe(1);

    for (const cookie of [oldCookie, otherCookie]) {
      const refused = await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } });
      expect(refused.status).toBe(401);
    }

    const me = await app.request("/api/v1/auth/me", { headers: { Cookie: newCookie } });
    expect(me.status).toBe(200);
    const meBody = await json<{ user: { username: string } }>(me);
    expect(meBody.user.username).toBe(TEST_USER.username);

    expect((await login(TEST_USER.username, TEST_USER.password)).res.status).toBe(401);
    expect((await login(TEST_USER.username, NEW_PASSWORD)).res.status).toBe(200);

    const boards = await app.request("/api/v1/workspaces/main/boards", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(boards.status).toBe(200);
  });
});

describe("signed-in password checks", () => {
  it("is not blocked by sign-in guesses for the username", async () => {
    for (const endpoint of ["password", "username"] as const) {
      const { app, login } = await setupApp({ trustProxy: 1 });
      const { cookie } = await login();
      for (let i = 0; i < 20; i++) {
        const { res } = await login(TEST_USER.username, "wrong password", {
          "X-Forwarded-For": `203.0.113.${i + 1}`,
        });
        expect(res.status).toBe(401);
      }
      const locked = await login(TEST_USER.username, TEST_USER.password, {
        "X-Forwarded-For": "203.0.113.99",
      });
      expect(locked.res.status).toBe(429);

      const body =
        endpoint === "password"
          ? { current: TEST_USER.password, next: NEW_PASSWORD }
          : { current: TEST_USER.password, username: "newname" };
      const res = await app.request(`/api/v1/auth/${endpoint}`, sessionInit(cookie, "POST", body));
      expect(res.status, endpoint).toBe(200);
    }
  });

  it("counts failed current passwords on the address without clearing them on success", async () => {
    const throttle = new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 });
    const { app, login } = await setupApp({ trustProxy: 1, throttle });
    const { cookie } = await login();
    const change = (current: string, username: string) =>
      app.request(
        "/api/v1/auth/username",
        withIp(sessionInit(cookie, "POST", { current, username }), "198.51.100.40"),
      );

    expect((await change("wrong password", "first")).status).toBe(401);
    expect((await change(TEST_USER.password, "first")).status).toBe(200);
    expect((await change(TEST_USER.password, "second")).status).toBe(200);
    expect((await change("wrong password", "third")).status).toBe(401);
    expect((await change(TEST_USER.password, "third")).status).toBe(429);
  });

  it("clears the per-session password bucket after a correct current password", async () => {
    const { app, login } = await setupApp({
      trustProxy: 1,
      accountThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    const { cookie } = await login();
    const change = (current: string, username: string) =>
      app.request(
        "/api/v1/auth/username",
        withIp(sessionInit(cookie, "POST", { current, username }), "198.51.100.42"),
      );

    expect((await change("wrong password", "first")).status).toBe(401);
    expect((await change(TEST_USER.password, "renamed")).status).toBe(200);
    expect((await change("wrong password", "second")).status).toBe(401);
    expect((await change("wrong password", "third")).status).toBe(401);
    expect((await change("wrong password", "fourth")).status).toBe(429);
  });

  it("gives back address and session reservations when a password check cannot proceed", async () => {
    const refused = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
      accountThrottle: new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 }),
    });
    const refusedSession = await refused.login();
    const changeRefused = (current: string, ip: string) =>
      refused.app.request(
        "/api/v1/auth/password",
        withIp(sessionInit(refusedSession.cookie, "POST", { current, next: NEW_PASSWORD }), ip),
      );

    expect((await changeRefused("wrong password", "198.51.100.41")).status).toBe(401);
    expect((await changeRefused(TEST_USER.password, "198.51.100.43")).status).toBe(429);
    const ip = { "X-Forwarded-For": "198.51.100.43" };
    expect((await refused.login("nobody-1", "wrong password", ip)).res.status).toBe(401);
    expect((await refused.login("nobody-2", "wrong password", ip)).res.status).toBe(401);

    const thrown = await setupApp({
      trustProxy: 1,
      throttle: new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 }),
      accountThrottle: new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 }),
    });
    const thrownSession = await thrown.login();
    const changeThrown = (current: string) =>
      thrown.app.request(
        "/api/v1/auth/password",
        withIp(sessionInit(thrownSession.cookie, "POST", { current, next: NEW_PASSWORD }), "198.51.100.44"),
      );

    expect((await changeThrown("x".repeat(1100))).status).toBe(400);
    expect((await changeThrown(TEST_USER.password)).status).toBe(200);
  });

  it("limits guesses with a stolen session in its own bucket across IPs", async () => {
    const { app, login } = await setupApp({
      trustProxy: 1,
      accountThrottle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    const { cookie } = await login();
    const change = (current: string, ip: string) => {
      const init = sessionInit(cookie, "POST", { current, next: NEW_PASSWORD });
      return app.request("/api/v1/auth/password", {
        ...init,
        headers: { ...(init.headers as Record<string, string>), "X-Forwarded-For": ip },
      });
    };

    expect((await change("wrong password", "198.51.100.1")).status).toBe(401);
    expect((await change("wrong password", "198.51.100.2")).status).toBe(401);
    const locked = await change(TEST_USER.password, "198.51.100.3");
    expect(locked.status).toBe(429);
    expect((await json<{ error: { code: string } }>(locked)).error.code).toBe("throttled");
  });
});

describe("username change", () => {
  it("refuses a wrong current password and changes the name with the right one, keeping sessions", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const wrong = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: "wrong password", username: "newname" }),
    );
    expect(wrong.status).toBe(401);
    expect((await json<{ error: { code: string } }>(wrong)).error.code).toBe("invalid_credentials");
    expect(wrong.headers.get("set-cookie")).toBeNull();

    const invalid = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: TEST_USER.password, username: "bad name" }),
    );
    expect(invalid.status).toBe(400);
    expect((await json<{ error: { code: string } }>(invalid)).error.code).toBe("invalid");

    const res = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: TEST_USER.password, username: "NewName" }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect((await json<{ user: { username: string } }>(res)).user.username).toBe("newname");

    const me = await app.request("/api/v1/auth/me", { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
    expect((await json<{ user: { username: string } }>(me)).user.username).toBe("newname");

    expect((await login(TEST_USER.username, TEST_USER.password)).res.status).toBe(401);
    expect((await login("newname", TEST_USER.password)).res.status).toBe(200);
  });

  it("renames only the second account when it changes its own username", async () => {
    const { app, login, db } = await setupApp();
    await addAccount(db, "blair", "blair password");
    const { cookie } = await login("blair", "blair password");

    const taken = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: "blair password", username: TEST_USER.username.toUpperCase() }),
    );
    expect(taken.status).toBe(409);
    const takenBody = await json<{ error: { code: string; message: string } }>(taken);
    expect(takenBody.error).toMatchObject({
      code: "conflict",
      message: "That username or email can't be used.",
    });

    const res = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: "blair password", username: "casey" }),
    );
    expect(res.status).toBe(200);
    expect((await json<{ user: { username: string } }>(res)).user.username).toBe("casey");
    expect((await login(TEST_USER.username, TEST_USER.password)).res.status).toBe(200);
    expect((await login("casey", "blair password")).res.status).toBe(200);
    expect((await login("blair", "blair password")).res.status).toBe(401);
  });

  it("refuses a bearer token and shares the password throttle", async () => {
    const { app, login } = await setupApp({
      throttle: new LoginThrottle({ maxAttempts: 2, windowMs: 60_000 }),
    });
    const { cookie } = await login();
    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "agent" }),
    );
    const { token } = await json<{ token: string }>(created);

    const withToken = await app.request("/api/v1/auth/username", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ current: TEST_USER.password, username: "newname" }),
    });
    expect(withToken.status).toBe(403);

    const wrong = { current: "wrong password", username: "newname" };
    expect((await app.request("/api/v1/auth/username", sessionInit(cookie, "POST", wrong))).status).toBe(401);
    expect(
      (
        await app.request(
          "/api/v1/auth/username",
          sessionInit(cookie, "POST", { current: "wrong password", username: "other" }),
        )
      ).status,
    ).toBe(401);
    const locked = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: TEST_USER.password, username: "newname" }),
    );
    expect(locked.status).toBe(429);
  });

  describe("email change", () => {
    it("refuses a wrong current password and a taken or invalid email, then signs in with the new one", async () => {
      const { app, db, login } = await setupApp();
      await addAccount(db, "blair", "blair password");
      const { cookie } = await login();

      const wrong = await app.request(
        "/api/v1/auth/email",
        sessionInit(cookie, "POST", { current: "wrong password", email: "new@example.com" }),
      );
      expect(wrong.status).toBe(401);
      expect(wrong.headers.get("set-cookie")).toBeNull();

      const invalid = await app.request(
        "/api/v1/auth/email",
        sessionInit(cookie, "POST", { current: TEST_USER.password, email: "not-an-email" }),
      );
      expect(invalid.status).toBe(400);

      const taken = await app.request(
        "/api/v1/auth/email",
        sessionInit(cookie, "POST", { current: TEST_USER.password, email: "BLAIR@example.com" }),
      );
      expect(taken.status).toBe(409);
      expect(await json(taken)).toMatchObject({
        error: { code: "conflict", message: "That username or email can't be used." },
      });

      const res = await app.request(
        "/api/v1/auth/email",
        sessionInit(cookie, "POST", { current: TEST_USER.password, email: " New@Example.com " }),
      );
      expect(res.status).toBe(200);
      expect((await json<{ user: { email: string; role: string } }>(res)).user).toMatchObject({
        email: "new@example.com",
        serverRole: "owner",
      });
      expect((await login(TEST_USER.username, TEST_USER.password)).res.status).toBe(200);
      expect((await login("new@example.com", TEST_USER.password)).res.status).toBe(200);
      expect((await login(TEST_USER.email, TEST_USER.password)).res.status).toBe(401);
    });
  });
});
