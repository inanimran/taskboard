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
      role: "member",
    };
    const first = await app.request("/api/v1/users", requestWithKey(cookie, "POST", input, "person-1"));
    expect(first.status).toBe(201);
    const created = await json<{ id: string; username: string }>(first);

    const repeat = await app.request("/api/v1/users", requestWithKey(cookie, "POST", input, "person-1"));
    expect(repeat.status).toBe(201);
    expect(await json(repeat)).toMatchObject({ id: created.id, username: "alexa" });

    const listed = await json<Array<{ username: string }>>(
      await app.request("/api/v1/users", { headers: { Cookie: cookie } }),
    );
    expect(listed.filter((user) => user.username === "alexa")).toHaveLength(1);

    const other = { ...input, username: "other", email: "other@example.com" };
    const conflict = await app.request("/api/v1/users", requestWithKey(cookie, "POST", other, "person-1"));
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({ error: { code: "idempotency_conflict" } });

    // A failed attempt does not spend the key.
    const taken = await app.request(
      "/api/v1/users",
      requestWithKey(
        cookie,
        "POST",
        { ...input, username: TEST_USER.username, email: "taken@example.com" },
        "person-2",
      ),
    );
    expect(taken.status).toBe(409);
    const retried = await app.request("/api/v1/users", requestWithKey(cookie, "POST", other, "person-2"));
    expect(retried.status).toBe(201);
  });

  it("replaces the first link on a repeated key so only one retried invite stays open", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const input = { kind: "invite", role: "member" };

    const firstRes = await app.request(
      "/api/v1/users/links",
      requestWithKey(cookie, "POST", input, "link-1"),
    );
    expect(firstRes.status).toBe(201);
    const first = await json<{ link: { id: string }; path: string }>(firstRes);
    const firstToken = tokenOf(first.path);
    expect((await publicLink(app, firstToken)).status).toBe(200);

    const secondRes = await app.request(
      "/api/v1/users/links",
      requestWithKey(cookie, "POST", input, "link-1"),
    );
    expect(secondRes.status).toBe(201);
    const second = await json<{ link: { id: string }; path: string }>(secondRes);
    const secondToken = tokenOf(second.path);
    expect(secondToken).not.toBe(firstToken);
    expect(second.link.id).not.toBe(first.link.id);
    expect((await publicLink(app, firstToken)).status).toBe(400);
    expect(await json(await publicLink(app, secondToken))).toEqual({ kind: "invite" });

    const listed = await json<Array<{ id: string }>>(
      await app.request("/api/v1/users/links", { headers: { Cookie: cookie } }),
    );
    expect(listed.map((link) => link.id)).toEqual([second.link.id]);

    const conflict = await app.request(
      "/api/v1/users/links",
      requestWithKey(cookie, "POST", { kind: "invite", role: "admin" }, "link-1"),
    );
    expect(conflict.status).toBe(409);
    expect(await json(conflict)).toMatchObject({ error: { code: "idempotency_conflict" } });

    const thirdRes = await app.request(
      "/api/v1/users/links",
      requestWithKey(cookie, "POST", input, "link-1"),
    );
    expect(thirdRes.status).toBe(201);
    const third = await json<{ link: { id: string }; path: string }>(thirdRes);
    const thirdToken = tokenOf(third.path);
    expect((await publicLink(app, secondToken)).status).toBe(400);
    expect((await publicLink(app, thirdToken)).status).toBe(200);
    const after = await json<Array<{ id: string }>>(
      await app.request("/api/v1/users/links", { headers: { Cookie: cookie } }),
    );
    expect(after.map((link) => link.id)).toEqual([third.link.id]);
  });

  it("replaces a reset link on a repeated key too", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const member = await json<{ id: string }>(
      await app.request(
        "/api/v1/users",
        sessionInit(cookie, "POST", {
          username: "blair",
          email: "blair@example.com",
          password: "blair password",
          role: "member",
        }),
      ),
    );
    const input = { kind: "reset", userId: member.id };
    const firstRes = await app.request(
      "/api/v1/users/links",
      requestWithKey(cookie, "POST", input, "reset-1"),
    );
    expect(firstRes.status).toBe(201);
    const first = await json<{ link: { id: string }; path: string }>(firstRes);
    const secondRes = await app.request(
      "/api/v1/users/links",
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
      await app.request("/api/v1/users/links", { headers: { Cookie: cookie } }),
    );
    expect(listed.map((link) => link.id)).toEqual([second.link.id]);
  });
});
