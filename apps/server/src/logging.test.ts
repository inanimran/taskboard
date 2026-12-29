import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { closeDb } from "@taskboard/core";
import { LoginThrottle } from "@taskboard/platform";
import { afterEach, describe, expect, it } from "vitest";
import type { createApp } from "./app";
import { configureLogging, runWithRequest } from "./log";
import { runTool } from "./mcp/tools/shared";
import {
  addAccount,
  json,
  sessionInit,
  setupApp,
  setupSetupApp,
  TEST_USER,
  workspaceIdOf,
} from "./test-util";

type App = Awaited<ReturnType<typeof createApp>>;

function capture(format: "text" | "json" = "json"): {
  lines: string[];
  records: () => Record<string, unknown>[];
} {
  const lines: string[] = [];
  configureLogging({ level: "debug", format, write: (line) => lines.push(line) });
  return {
    lines,
    records: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

function appFetch(app: App): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    return app.request(`${url.pathname}${url.search}`, init);
  };
}

async function connect(app: App, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://taskboard.test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: appFetch(app),
  });
  const client = new Client({ name: "taskboard-test", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

async function createToken(app: App, cookie: string, name: string): Promise<string> {
  const res = await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name }));
  expect(res.status).toBe(201);
  return (await json<{ token: string }>(res)).token;
}

afterEach(() => {
  configureLogging({ level: "error", format: "text", write: () => {} });
});

describe("request logging", () => {
  it("sets X-Request-Id on normal, 404 and 500 responses and logs the 500 once with its id", async () => {
    const { lines, records } = capture();
    const { app, login, db } = await setupApp();
    const { cookie } = await login();

    const normal = await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: cookie } });
    expect(normal.status).toBe(200);
    const normalId = normal.headers.get("x-request-id");
    expect(normalId).toMatch(/^[0-9a-f]{32}$/);

    const notFound = await app.request("/does-not-exist");
    expect(notFound.status).toBe(404);
    const notFoundId = notFound.headers.get("x-request-id");
    expect(notFoundId).toMatch(/^[0-9a-f]{32}$/);
    expect(notFoundId).not.toBe(normalId);

    await closeDb(db);
    const failed = await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: cookie } });
    expect(failed.status).toBe(500);
    const failedId = failed.headers.get("x-request-id");
    expect(failedId).toMatch(/^[0-9a-f]{32}$/);
    const body = await json<{ error: { code: string; message: string } }>(failed);
    expect(body.error.code).toBe("internal_error");
    expect(body.error.message).toBe(`Internal server error (request ${failedId})`);

    const all = records();
    const requestLine = all.find((line) => line.msg === "request" && line.requestId === failedId);
    expect(requestLine).toMatchObject({
      level: "error",
      method: "GET",
      path: "/api/v1/workspaces/:workspace/boards",
      status: 500,
    });
    const errorLines = all.filter((line) => line.requestId === failedId && line.err !== undefined);
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0]).toMatchObject({ level: "error", component: "server", msg: "request failed" });
    expect(lines.join("")).toContain(failedId as string);
  });

  it("logs the actor for sessions and tokens and never logs the query string", async () => {
    const { lines, records } = capture();
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "agent");

    lines.length = 0;
    const sessionRes = await app.request("/api/v1/auth/me?q=secret-search-text&x=1", {
      headers: { Cookie: cookie },
    });
    expect(sessionRes.status).toBe(200);
    const sessionId = sessionRes.headers.get("x-request-id");
    const sessionLine = records().find((line) => line.msg === "request" && line.requestId === sessionId);
    expect(sessionLine).toMatchObject({
      level: "info",
      actor: TEST_USER.username,
      method: "GET",
      path: "/api/v1/auth/me",
      status: 200,
    });
    expect(typeof sessionLine?.ms).toBe("number");
    expect(lines.join("")).not.toContain("secret-search-text");

    lines.length = 0;
    const tokenRes = await app.request("/api/v1/auth/me?q=another-secret", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(tokenRes.status).toBe(200);
    const tokenId = tokenRes.headers.get("x-request-id");
    const tokenLine = records().find((line) => line.msg === "request" && line.requestId === tokenId);
    expect(tokenLine).toMatchObject({
      level: "info",
      actor: "token:agent",
      path: "/api/v1/auth/me",
    });
    expect(lines.join("")).not.toContain("another-secret");

    lines.length = 0;
    const health = await app.request("/healthz");
    expect(health.headers.get("x-request-id")).toMatch(/^[0-9a-f]{32}$/);
    expect(lines).toHaveLength(0);
  });

  it("exposes X-Request-Id through CORS", async () => {
    capture();
    const { app } = await setupApp({ corsOrigin: "http://localhost:4830" });
    const res = await app.request("/api/v1/workspaces/main/boards", {
      headers: { Origin: "http://localhost:4830" },
    });
    expect(res.headers.get("access-control-expose-headers")).toContain("X-Request-Id");
  });

  it("keeps ids and actors apart for two requests at the same time", async () => {
    const { records } = capture();
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const tokenA = await createToken(app, cookie, "agentA");
    const tokenB = await createToken(app, cookie, "agentB");

    const [resA, resB] = await Promise.all([
      app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${tokenA}` } }),
      app.request("/api/v1/auth/me", { headers: { Authorization: `Bearer ${tokenB}` } }),
    ]);
    const idA = resA.headers.get("x-request-id");
    const idB = resB.headers.get("x-request-id");
    expect(idA).not.toBe(idB);
    const lines = records().filter((line) => line.msg === "request" && line.path === "/api/v1/auth/me");
    const lineA = lines.find((line) => line.requestId === idA);
    const lineB = lines.find((line) => line.requestId === idB);
    expect(lineA).toMatchObject({ requestId: idA, actor: "token:agentA" });
    expect(lineB).toMatchObject({ requestId: idB, actor: "token:agentB" });
  });

  it("sets X-Request-Id on 413 and 429 responses", async () => {
    capture();
    const throttle = new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 });
    const { app } = await setupApp({ throttle });

    const tooLarge = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ username: "alex", password: "x".repeat(1_048_577) }),
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers.get("x-request-id")).toMatch(/^[0-9a-f]{32}$/);

    const wrong = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ username: "alex", password: "wrong password" }),
    });
    expect(wrong.status).toBe(401);
    const throttled = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ username: "alex", password: "wrong password" }),
    });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("x-request-id")).toMatch(/^[0-9a-f]{32}$/);
  });

  it("logs web files at debug only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taskboard-web-"));
    try {
      writeFileSync(
        join(dir, "index.html"),
        "<!doctype html><html><head><title>taskboard</title></head><body></body></html>",
      );
      const { app } = await setupApp({ webDist: dir });
      const infoLines: string[] = [];
      configureLogging({ level: "info", format: "json", write: (line) => infoLines.push(line) });
      expect((await app.request("/")).status).toBe(200);
      expect(infoLines).toHaveLength(0);

      const debugLines: string[] = [];
      configureLogging({ level: "debug", format: "json", write: (line) => debugLines.push(line) });
      expect((await app.request("/")).status).toBe(200);
      expect(debugLines.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual(
        expect.objectContaining({ level: "debug", msg: "request", path: "/" }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("quotes a hostile request path and token name in text logs", async () => {
    const { lines } = capture("text");
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "x status=500");
    lines.length = 0;

    const res = await app.request("/api/v1/a%20status=500%20ms=0", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(404);
    const output = lines.join("");
    expect(output).toContain('path="/api/v1/a status=500 ms=0"');
    expect(output).toContain('actor="token:x status=500"');
    expect(output).toContain("status=404");
  });
});

describe("tool call logging", () => {
  it("logs the tool name and ok without arguments or results", async () => {
    const { lines, records } = capture();
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const token = await createToken(app, cookie, "agent");
    const client = await connect(app, token);
    try {
      lines.length = 0;
      const created = await client.callTool({
        name: "create_board",
        arguments: { name: "Secret board name", key: "SEC" },
      });
      expect(created.isError).not.toBe(true);

      const okLine = records().find((line) => line.msg === "tool call" && line.tool === "create_board");
      expect(okLine).toMatchObject({
        level: "info",
        component: "mcp",
        tool: "create_board",
        ok: true,
        actor: "token:agent",
      });
      expect(typeof okLine?.ms).toBe("number");
      expect(okLine?.requestId).toMatch(/^[0-9a-f]{32}$/);
      expect(lines.join("")).not.toContain("Secret board name");

      const failed = await client.callTool({
        name: "get_board",
        arguments: { board: "NOPE-404" },
      });
      expect(failed.isError).toBe(true);
      const failedLine = records().find((line) => line.msg === "tool call" && line.tool === "get_board");
      expect(failedLine).toMatchObject({ tool: "get_board", ok: false });
      expect(lines.join("")).not.toContain("NOPE-404");

      const badArgs = await client.callTool({
        name: "list_boards",
        arguments: { include_archived: "yes" },
      });
      expect(badArgs.isError).toBe(true);
      expect(
        records().find((line) => line.msg === "tool call" && line.tool === "list_boards" && !line.ok),
      ).toMatchObject({ tool: "list_boards", ok: false });

      const unknown = await client.callTool({ name: "not a tool", arguments: {} });
      expect(unknown.isError).toBe(true);
      expect(records().find((line) => line.msg === "tool call" && line.tool === "not a tool")).toMatchObject({
        tool: "not a tool",
        ok: false,
      });
      expect(records().filter((line) => line.msg === "tool call")).toHaveLength(4);
    } finally {
      await client.close();
    }
  });

  it("adds the request id to an MCP internal error", async () => {
    const { records } = capture();
    const requestId = "0123456789abcdef0123456789abcdef";
    const result = await runWithRequest(requestId, () =>
      runTool(() => {
        throw new Error("boom");
      }),
    );
    expect(result.isError).toBe(true);
    const content = result.content as { text?: string }[];
    expect(content[0]?.text).toBe(`Internal error (request ${requestId})`);
    expect(records().find((line) => line.msg === "tool failed")).toMatchObject({
      level: "error",
      component: "mcp",
      requestId,
    });
  });
});

describe("sign-in logging", () => {
  it("logs failed login without the typed username or password", async () => {
    const { lines, records } = capture();
    const { app } = await setupApp({ trustProxy: 1 });
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Taskboard": "1",
        "X-Forwarded-For": "198.51.100.7",
      },
      body: JSON.stringify({
        username: "typed-secret-username",
        password: "typed-secret-password",
      }),
    });
    expect(res.status).toBe(401);

    const raw = lines.join("");
    expect(raw).not.toContain("typed-secret-username");
    expect(raw).not.toContain("typed-secret@example.com");
    expect(raw).not.toContain("typed-secret-password");
    const line = records().find((item) => item.msg === "sign-in failed");
    expect(line).toMatchObject({
      level: "warn",
      component: "auth",
      ip: "198.51.100.7",
      reason: "credentials",
    });
    expect(line).not.toHaveProperty("actor");
    expect(line).not.toHaveProperty("username");
  });

  it("logs a signed-in user with ip and actor", async () => {
    const { records } = capture();
    const { login } = await setupApp({ trustProxy: 1 });
    const res = await login(TEST_USER.username, TEST_USER.password, {
      "X-Forwarded-For": "198.51.100.8",
    });
    expect(res.res.status).toBe(200);
    const line = records().find((item) => item.msg === "signed in");
    expect(line).toMatchObject({
      level: "info",
      component: "auth",
      ip: "198.51.100.8",
      actor: TEST_USER.username,
    });
  });

  it("logs a wrong setup code without the typed username or password", async () => {
    const { lines, records } = capture();
    const { app } = await setupSetupApp({ setupCode: "ABCD-EFGH", trustProxy: 1 });
    const res = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Taskboard": "1",
        "X-Forwarded-For": "198.51.100.9",
      },
      body: JSON.stringify({
        code: "WXYZ-2345",
        username: "typed-secret-username",
        email: "typed-secret@example.com",
        password: "typed-secret-password",
      }),
    });
    expect(res.status).toBe(401);
    const raw = lines.join("");
    expect(raw).not.toContain("typed-secret-username");
    expect(raw).not.toContain("typed-secret@example.com");
    expect(raw).not.toContain("typed-secret-password");
    const line = records().find((item) => item.msg === "sign-in failed");
    expect(line).toMatchObject({ level: "warn", component: "auth", reason: "setup_code" });
  });

  it("logs a wrong current password and throttling", async () => {
    const { lines, records } = capture();
    const throttle = new LoginThrottle({ maxAttempts: 1, windowMs: 60_000 });
    const { app, login } = await setupApp({ throttle, trustProxy: 1 });
    const { cookie } = await login();
    lines.length = 0;

    const wrong = await app.request(
      "/api/v1/auth/password",
      sessionInit(cookie, "POST", {
        current: "typed-secret-password",
        next: "a new long password",
      }),
    );
    expect(wrong.status).toBe(401);
    expect(lines.join("")).not.toContain("typed-secret-password");
    expect(records().find((item) => item.msg === "sign-in failed")).toMatchObject({
      level: "warn",
      reason: "current_password",
    });

    lines.length = 0;
    const locked = await app.request(
      "/api/v1/auth/password",
      sessionInit(cookie, "POST", {
        current: TEST_USER.password,
        next: "a new long password",
      }),
    );
    expect(locked.status).toBe(429);
    expect(records().find((item) => item.msg === "sign-in failed")).toMatchObject({
      level: "warn",
      reason: "throttled",
    });
  });

  it("warns once when login requests carry X-Forwarded-For without TRUST_PROXY", async () => {
    const message =
      "requests come through a proxy but TRUST_PROXY is 0, so everyone shares one address for sign-in limits";
    const forwarded = "203.0.113.77";
    const { lines, records } = capture();
    const { login } = await setupApp();
    const headers = { "X-Forwarded-For": forwarded };
    expect((await login(TEST_USER.username, TEST_USER.password, headers)).res.status).toBe(200);
    expect((await login(TEST_USER.username, TEST_USER.password, headers)).res.status).toBe(200);
    const warnings = records().filter((line) => line.msg === message);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: "warn", component: "auth" });
    expect(lines.join("")).not.toContain(forwarded);

    const trusted = capture();
    const trustedApp = await setupApp({ trustProxy: 1 });
    expect((await trustedApp.login(TEST_USER.username, TEST_USER.password, headers)).res.status).toBe(200);
    expect(trusted.records().some((line) => line.msg === message)).toBe(false);
  });

  it("names the target user id on user, link and password logs", async () => {
    const { lines, records } = capture();
    const { app, login } = await setupApp({ linkThrottle: new LoginThrottle({ maxAttempts: 50 }) });
    const { cookie } = await login();
    const created = await json<{ id: string }>(
      await app.request(
        "/api/v1/server/accounts",
        sessionInit(cookie, "POST", {
          username: "blair",
          email: "blair@example.com",
          password: "blair password",
          workspace: "main",
          role: "member",
        }),
      ),
    );
    expect(records().find((item) => item.msg === "user created")).toMatchObject({
      component: "auth",
      actor: TEST_USER.username,
      userId: created.id,
    });
    await app.request(
      `/api/v1/server/accounts/${created.id}`,
      sessionInit(cookie, "PATCH", { disabled: true }),
    );
    expect(records().find((item) => item.msg === "user disabled")).toMatchObject({
      component: "auth",
      userId: created.id,
    });
    await app.request(
      `/api/v1/server/accounts/${created.id}`,
      sessionInit(cookie, "PATCH", { disabled: false }),
    );
    expect(records().find((item) => item.msg === "user enabled")).toMatchObject({
      component: "auth",
      userId: created.id,
    });
    await app.request(
      `/api/v1/workspaces/main/members/${created.id}`,
      sessionInit(cookie, "PATCH", { role: "admin" }),
    );
    expect(records().find((item) => item.msg === "role changed")).toMatchObject({
      component: "workspaces",
      userId: created.id,
    });

    const link1 = await json<{ link: { id: string }; path: string }>(
      await app.request("/api/v1/server/reset-links", sessionInit(cookie, "POST", { userId: created.id })),
    );
    expect(records().find((item) => item.msg === "link created")).toMatchObject({
      component: "auth",
      actor: TEST_USER.username,
      userId: created.id,
    });
    const token = link1.path.slice(link1.path.indexOf("#") + 1);
    const revoked = await app.request(
      `/api/v1/server/reset-links/${link1.link.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(revoked.status).toBe(204);
    expect(records().find((item) => item.msg === "link revoked")).toMatchObject({
      component: "auth",
      userId: created.id,
    });

    const link2 = await json<{ path: string }>(
      await app.request("/api/v1/server/reset-links", sessionInit(cookie, "POST", { userId: created.id })),
    );
    const resetToken = link2.path.slice(link2.path.indexOf("#") + 1);
    const accepted = await app.request("/api/v1/auth/link/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ token: resetToken, password: "new blair password" }),
    });
    expect(accepted.status).toBe(200);
    expect(records().find((item) => item.msg === "link used")).toMatchObject({
      component: "auth",
      userId: created.id,
    });
    expect(
      records().find((item) => item.msg === "password reset" && item.userId === created.id),
    ).toMatchObject({ component: "auth", userId: created.id });

    const adminReset = await app.request(
      `/api/v1/server/accounts/${created.id}/password`,
      sessionInit(cookie, "POST", { password: "another blair password" }),
    );
    expect(adminReset.status).toBe(200);
    expect(
      records().filter((item) => item.msg === "password reset" && item.userId === created.id).length,
    ).toBeGreaterThanOrEqual(2);
    expect(lines.join("")).not.toContain(token);
    expect(lines.join("")).not.toContain(resetToken);
    expect(lines.join("")).not.toContain("blair@example.com");
    expect(lines.join("")).not.toContain("another blair password");
  });
  it("logs token creation and revocation with the key owner's id", async () => {
    const { records } = capture();
    const { app, db, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    const member = await addAccount(db, "member", "member password");
    const { cookie: memberCookie } = await login("member", "member password");
    const created = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(memberCookie, "POST", { name: "member key" }),
    );
    expect(created.status).toBe(201);
    const token = await json<{ record: { id: string } }>(created);
    expect(records()).toContainEqual(
      expect.objectContaining({ msg: "token created", userId: member.id, component: "auth" }),
    );
    const revoked = await app.request(
      `/api/v1/workspaces/main/tokens/${token.record.id}`,
      sessionInit(ownerCookie, "DELETE"),
    );
    expect(revoked.status).toBe(204);
    expect(records()).toContainEqual(
      expect.objectContaining({ msg: "token revoked", userId: member.id, component: "auth" }),
    );
  });
});

describe("workspaces in the log", () => {
  it("are named by id on every line of a request in one, never by name or address", async () => {
    const { lines, records } = capture();
    const { app, db, login } = await setupApp();
    const id = await workspaceIdOf(db);
    await db.execute("update workspaces set slug = 'acme-secret', name = 'Acme Secret'");
    const { cookie } = await login();
    const headers = { Cookie: cookie };
    const at = "/api/v1/workspaces/acme-secret";
    await app.request(`${at}/boards`, { headers });
    await app.request(`/api/v1/workspaces/${id}/boards`, { headers });
    const made = await app.request(`${at}/tokens`, sessionInit(cookie, "POST", { name: "key" }));
    const { token } = await json<{ token: string }>(made);
    await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_boards", arguments: {} },
      }),
    });
    await app.request("/acme-secret/boards/b1", { headers });
    await app.request("/api/v1/workspaces/other-secret/boards", { headers });
    await app.request("/api/v1/auth/me", { headers });

    const requests = records().filter((record) => record.msg === "request");
    const inside = requests.filter((record) => record.path === "/api/v1/workspaces/:workspace/boards");
    expect(inside.map((record) => record.workspaceId)).toEqual([id, id, undefined]);
    expect(records().find((record) => record.msg === "token created")).toMatchObject({ workspaceId: id });
    expect(records().find((record) => record.msg === "tool call")).toMatchObject({ workspaceId: id });
    expect(requests.find((record) => record.path === "/:workspace/boards/b1")).toBeDefined();
    expect(requests.find((record) => record.path === "/api/v1/auth/me")).not.toHaveProperty("workspaceId");
    expect(lines.join("")).not.toMatch(/secret/i);
  });
});
