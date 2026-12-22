import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp, TEST_USER } from "./test-util";

const NEW_PASSWORD = "new correct horse";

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
    const created = await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "agent" }));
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

    const created = await app.request("/api/v1/tokens", sessionInit(oldCookie, "POST", { name: "agent" }));
    const { token } = await json<{ token: string }>(created);

    let closedStreams = 0;
    events.subscribe((event) => {
      if ("type" in event && event.type === "invalidate" && event.auth === "all") closedStreams += 1;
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

    const boards = await app.request("/api/v1/boards", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(boards.status).toBe(200);
  });
});
