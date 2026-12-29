import { createHash } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { requestHashOf } from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp, TEST_USER } from "./test-util";

function requestWithKey(cookie: string, method: string, body: unknown, idempotencyKey?: string): RequestInit {
  const init = sessionInit(cookie, method, body);
  if (!idempotencyKey) return init;
  return {
    ...init,
    headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": idempotencyKey },
  };
}

function tokenOf(path: string): string {
  const hash = path.indexOf("#");
  if (hash === -1) throw new Error("link path has no token");
  return path.slice(hash + 1);
}

async function publicLink(app: Awaited<ReturnType<typeof setupApp>>["app"], token: string) {
  return await app.request("/api/v1/auth/link", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
    body: JSON.stringify({ token }),
  });
}

describe("account creates with Idempotency-Key", () => {
  it("creates one person for a repeated key and rejects a different request with it", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const input = {
      username: "alexa",
      email: "alexa@example.com",
      password: "alexa password",
      workspace: "main",
      role: "member",
    };
    const first = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", input, "person-1"),
    );
    expect(first.status).toBe(201);
    const created = await json<{ id: string; username: string }>(first);

    const repeat = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", input, "person-1"),
    );
    expect(repeat.status).toBe(201);
    expect(await json(repeat)).toMatchObject({ id: created.id, username: "alexa" });

    const listed = await json<Array<{ username: string }>>(
      await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: cookie } }),
    );
    expect(listed.filter((user) => user.username === "alexa")).toHaveLength(1);

    const other = { ...input, username: "other", email: "other@example.com" };
    const conflict = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", other, "person-1"),
    );
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({ error: { code: "idempotency_conflict" } });

    // A failed attempt does not spend the key.
    const taken = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(
        cookie,
        "POST",
        { ...input, username: TEST_USER.username, email: "taken@example.com" },
        "person-2",
      ),
    );
    expect(taken.status).toBe(409);
    const retried = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", other, "person-2"),
    );
    expect(retried.status).toBe(201);
  });

  it("replaces the first link on a repeated key so only one retried invite stays open", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const input = { role: "member" };

    const firstRes = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", input, "link-1"),
    );
    expect(firstRes.status).toBe(201);
    const first = await json<{ link: { id: string }; path: string }>(firstRes);
    const firstToken = tokenOf(first.path);
    expect((await publicLink(app, firstToken)).status).toBe(200);

    const secondRes = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", input, "link-1"),
    );
    expect(secondRes.status).toBe(201);
    const second = await json<{ link: { id: string }; path: string }>(secondRes);
    const secondToken = tokenOf(second.path);
    expect(secondToken).not.toBe(firstToken);
    expect(second.link.id).not.toBe(first.link.id);
    expect((await publicLink(app, firstToken)).status).toBe(400);
    expect(await json(await publicLink(app, secondToken))).toEqual({
      kind: "invite",
      workspaceId: expect.any(String),
      workspaceName: "Workspace",
      archived: false,
      role: "member",
    });

    const listed = await json<Array<{ id: string }>>(
      await app.request("/api/v1/workspaces/main/invites", { headers: { Cookie: cookie } }),
    );
    expect(listed.map((link) => link.id)).toEqual([second.link.id]);

    const conflict = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", { role: "admin" }, "link-1"),
    );
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({ error: { code: "idempotency_conflict" } });

    const thirdRes = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", input, "link-1"),
    );
    expect(thirdRes.status).toBe(201);
    const third = await json<{ link: { id: string }; path: string }>(thirdRes);
    const thirdToken = tokenOf(third.path);
    expect((await publicLink(app, secondToken)).status).toBe(400);
    expect((await publicLink(app, thirdToken)).status).toBe(200);
    const after = await json<Array<{ id: string }>>(
      await app.request("/api/v1/workspaces/main/invites", { headers: { Cookie: cookie } }),
    );
    expect(after.map((link) => link.id)).toEqual([third.link.id]);
  });

  it("replaces a reset link on a repeated key too", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const member = await json<{ id: string }>(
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
    const input = { userId: member.id };
    const firstRes = await app.request(
      "/api/v1/server/reset-links",
      requestWithKey(cookie, "POST", input, "reset-1"),
    );
    expect(firstRes.status).toBe(201);
    const first = await json<{ link: { id: string }; path: string }>(firstRes);
    const secondRes = await app.request(
      "/api/v1/server/reset-links",
      requestWithKey(cookie, "POST", input, "reset-1"),
    );
    expect(secondRes.status).toBe(201);
    const second = await json<{ link: { id: string }; path: string }>(secondRes);
    expect((await publicLink(app, tokenOf(first.path))).status).toBe(400);
    expect(await json(await publicLink(app, tokenOf(second.path)))).toEqual({
      kind: "reset",
      username: "blair",
    });
    const listed = await json<Array<{ id: string; kind: string }>>(
      await app.request("/api/v1/server/reset-links", { headers: { Cookie: cookie } }),
    );
    expect(listed.map((link) => link.id)).toEqual([second.link.id]);
  });
});

describe("idempotency checks on account writes", () => {
  it("checks the caller's current role before replaying user and link creates", async () => {
    const { app, login } = await setupApp();
    const { cookie: ownerCookie } = await login();

    const admin = await json<{ id: string }>(
      await app.request(
        "/api/v1/server/accounts",
        sessionInit(ownerCookie, "POST", {
          username: "formeradmin",
          email: "formeradmin@example.com",
          password: "former admin password",
          workspace: "main",
          role: "admin",
        }),
      ),
    );
    const setServerRole = (serverRole: string) =>
      app.request(`/api/v1/server/accounts/${admin.id}`, sessionInit(ownerCookie, "PATCH", { serverRole }));
    expect((await setServerRole("admin")).status).toBe(200);
    const { cookie: adminCookie } = await login("formeradmin", "former admin password");
    const personInput = {
      username: "addbyadmin",
      email: "addbyadmin@example.com",
      password: "person password",
      workspace: "main",
      role: "member",
    };
    expect(
      (
        await app.request(
          "/api/v1/server/accounts",
          requestWithKey(adminCookie, "POST", personInput, "person-by-admin"),
        )
      ).status,
    ).toBe(201);
    const linkInput = { role: "member" };
    expect(
      (
        await app.request(
          "/api/v1/workspaces/main/invites",
          requestWithKey(adminCookie, "POST", linkInput, "link-by-admin"),
        )
      ).status,
    ).toBe(201);

    expect(
      (
        await app.request(
          `/api/v1/workspaces/main/members/${admin.id}`,
          sessionInit(ownerCookie, "PATCH", { role: "member" }),
        )
      ).status,
    ).toBe(200);
    expect((await setServerRole("member")).status).toBe(200);

    const personReplay = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(adminCookie, "POST", personInput, "person-by-admin"),
    );
    expect(personReplay.status).toBe(403);
    expect(await json(personReplay)).toMatchObject({ error: { code: "forbidden" } });
    const linkReplay = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(adminCookie, "POST", linkInput, "link-by-admin"),
    );
    expect(linkReplay.status).toBe(403);
    expect(await json(linkReplay)).toMatchObject({ error: { code: "forbidden" } });
  });

  it("answers a replay with another password like the right one and leaves the password alone", async () => {
    const { app, db, login } = await setupApp();
    const { cookie } = await login();
    const input = {
      username: "secretperson",
      email: "secretperson@example.com",
      password: "first secret password",
      workspace: "main",
      role: "member",
    };
    const first = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", input, "secret-person"),
    );
    expect(first.status).toBe(201);
    const created = await json<{ id: string; username: string }>(first);

    const rows = await db.select().from(schema.serverIdempotencyKeys);
    const row = rows.find((item) => item.key === "secret-person");
    expect(row).toBeDefined();
    const canonical = JSON.stringify({
      email: input.email,
      password: input.password,
      workspace: "main",
      role: input.role,
      username: input.username,
    });
    const leaked = createHash("sha256").update(`account\n${canonical}`).digest("hex");
    expect(row?.requestHash).not.toBe(leaked);
    expect(row?.requestHash).toBe(
      requestHashOf("account", {
        username: input.username,
        email: input.email,
        serverRole: "member",
        workspace: "main",
        role: input.role,
      }),
    );

    const anotherPassword = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", { ...input, password: "second secret password" }, "secret-person"),
    );
    expect(anotherPassword.status).toBe(201);
    expect(await json(anotherPassword)).toMatchObject({
      id: created.id,
      username: created.username,
    });
    const rightPassword = await app.request(
      "/api/v1/server/accounts",
      requestWithKey(cookie, "POST", input, "secret-person"),
    );
    expect(rightPassword.status).toBe(201);
    expect(await json(rightPassword)).toMatchObject({
      id: created.id,
      username: created.username,
    });

    const listed = await json<Array<{ username: string }>>(
      await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: cookie } }),
    );
    expect(listed.filter((user) => user.username === "secretperson")).toHaveLength(1);
    const signIn = (password: string) =>
      app.request("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({ username: "secretperson", password }),
      });
    expect((await signIn("first secret password")).status).toBe(200);
    expect((await signIn("second secret password")).status).toBe(401);
  });

  it("answers gone instead of minting again after the first link was used or revoked", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const invite = { role: "member" };

    const usedRes = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", invite, "used-link-key"),
    );
    expect(usedRes.status).toBe(201);
    const used = await json<{ link: { id: string }; path: string }>(usedRes);
    const accepted = await app.request("/api/v1/auth/link/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({
        token: tokenOf(used.path),
        username: "joinedperson",
        email: "joinedperson@example.com",
        password: "joined person password",
      }),
    });
    expect(accepted.status).toBe(200);
    const usedReplay = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", invite, "used-link-key"),
    );
    expect(usedReplay.status).toBe(409);
    expect(await json(usedReplay)).toMatchObject({ error: { code: "idempotency_gone" } });

    const revokedRes = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", invite, "revoked-link-key"),
    );
    expect(revokedRes.status).toBe(201);
    const revoked = await json<{ link: { id: string } }>(revokedRes);
    expect(
      (await app.request(`/api/v1/workspaces/main/invites/${revoked.link.id}`, sessionInit(cookie, "DELETE")))
        .status,
    ).toBe(204);
    const revokedReplay = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", invite, "revoked-link-key"),
    );
    expect(revokedReplay.status).toBe(409);
    expect(await json(revokedReplay)).toMatchObject({ error: { code: "idempotency_gone" } });
  });

  it("answers gone for an expired link on replay with the same key", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { app, login } = await setupApp({ now: () => now });
    const { cookie } = await login();
    const invite = { role: "member" };
    const first = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", invite, "expired-link-key"),
    );
    expect(first.status).toBe(201);
    now = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
    const replay = await app.request(
      "/api/v1/workspaces/main/invites",
      requestWithKey(cookie, "POST", invite, "expired-link-key"),
    );
    expect(replay.status).toBe(409);
    expect(await json(replay)).toMatchObject({ error: { code: "idempotency_gone" } });
  });
});
