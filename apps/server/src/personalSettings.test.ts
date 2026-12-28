import * as schema from "@taskboard/database/schema";
import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp, setupSetupApp } from "./test-util";

type SettingsBody = {
  personal: {
    timezone: string;
    timeFormat: string;
    defaultBoardId: string | null;
    agentSeenAt: string | null;
  };
  shared: { timezone: string; defaultStages: { name: string; color: string | null }[] };
};

async function withEnvTz<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const old = process.env.TZ;
  if (value === undefined) delete process.env.TZ;
  else process.env.TZ = value;
  try {
    return await fn();
  } finally {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  }
}

async function addOldAgentActivity(db: Awaited<ReturnType<typeof setupApp>>["db"]) {
  const since = new Date("2026-12-01T00:00:00.000Z").toISOString();
  await db.insert(schema.boards).values({
    id: "old-board",
    name: "Old",
    key: "OLD",
    createdAt: since,
    updatedAt: since,
  });
  await db.insert(schema.tasks).values({
    id: "old-task",
    number: 1,
    boardId: "old-board",
    title: "Old task",
    createdAt: since,
    updatedAt: since,
  });
  await db.insert(schema.taskActivity).values({
    id: "old-activity",
    taskId: "old-task",
    boardId: "old-board",
    action: "task.updated",
    actor: "token:old",
    details: { changes: { title: { from: "A", to: "B" } } },
    at: since,
  });
}

describe("personal settings API", () => {
  it("returns personal and shared settings with the caller's default board", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const first = await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: "First" }));
    const firstBoard = await json<{ id: string }>(first);
    const second = await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: "Second" }));
    const secondBoard = await json<{ id: string }>(second);
    const initial = await json<SettingsBody>(
      await app.request("/api/v1/settings", { headers: { Cookie: cookie } }),
    );
    expect(initial.personal).toMatchObject({
      timezone: "UTC",
      timeFormat: "auto",
      defaultBoardId: firstBoard.id,
      agentSeenAt: expect.any(String),
    });
    expect(initial.shared).toMatchObject({ timezone: "UTC" });
    expect(initial.shared.defaultStages).toHaveLength(3);

    const patched = await app.request(
      "/api/v1/settings",
      sessionInit(cookie, "PATCH", {
        personal: { timezone: "Asia/Tokyo", timeFormat: "24h", defaultBoardId: secondBoard.id },
      }),
    );
    expect(patched.status).toBe(200);
    expect(await json<SettingsBody>(patched)).toMatchObject({
      personal: { timezone: "Asia/Tokyo", timeFormat: "24h", defaultBoardId: secondBoard.id },
    });
    const bounced = await app.request(`/api/v1/boards/${secondBoard.id}/archive`, {
      ...sessionInit(cookie, "POST"),
    });
    expect(bounced.status).toBe(200);
    const afterArchive = await json<SettingsBody>(
      await app.request("/api/v1/settings", { headers: { Cookie: cookie } }),
    );
    expect(afterArchive.personal.defaultBoardId).toBe(firstBoard.id);
  });

  it("makes setup store the browser zone in personal and shared settings, with nothing old unseen", async () => {
    await withEnvTz(undefined, async () => {
      const now = new Date("2026-12-28T12:00:00.000Z");
      const { db, app } = await setupSetupApp({
        setupCode: "ABCD-EFGH",
        now: () => now,
      });
      await addOldAgentActivity(db);
      const res = await app.request("/api/v1/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({
          code: "ABCD-EFGH",
          username: "owner",
          email: "owner@example.com",
          password: "correct horse",
          timezone: "Asia/Tokyo",
        }),
      });
      expect(res.status).toBe(200);
      const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const settings = await json<SettingsBody>(
        await app.request("/api/v1/settings", { headers: { Cookie: cookie } }),
      );
      expect(settings.personal).toMatchObject({ timezone: "Asia/Tokyo", defaultBoardId: "old-board" });
      expect(settings.shared.timezone).toBe("Asia/Tokyo");
      expect(
        (
          await json<{ total: number }>(
            await app.request("/api/v1/agent-changes", { headers: { Cookie: cookie } }),
          )
        ).total,
      ).toBe(0);
      expect(
        (
          await json<{ agentChanges: number }>(
            await app.request("/api/v1/activity/unseen", { headers: { Cookie: cookie } }),
          )
        ).agentChanges,
      ).toBe(0);
      const task = await json<{ agentChanged: boolean }>(
        await app.request("/api/v1/tasks/old-task", { headers: { Cookie: cookie } }),
      );
      expect(task.agentChanged).toBe(false);
    });
  });

  it("does not replace the shared zone on setup when TZ is set", async () => {
    await withEnvTz("Europe/London", async () => {
      const { app } = await setupSetupApp({ setupCode: "ABCD-EFGH" });
      const res = await app.request("/api/v1/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({
          code: "ABCD-EFGH",
          username: "owner",
          email: "owner@example.com",
          password: "correct horse",
          timezone: "Asia/Tokyo",
        }),
      });
      expect(res.status).toBe(200);
      const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const settings = await json<SettingsBody>(
        await app.request("/api/v1/settings", { headers: { Cookie: cookie } }),
      );
      expect(settings.personal.timezone).toBe("Asia/Tokyo");
      expect(settings.shared.timezone).toBe("Europe/London");
    });
  });

  it("starts admin-created accounts with the shared zone and nothing old unseen", async () => {
    const { app, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    const shared = await app.request(
      "/api/v1/settings",
      sessionInit(ownerCookie, "PATCH", { shared: { timezone: "Europe/Berlin" } }),
    );
    expect(shared.status).toBe(200);
    const board = await json<{ id: string }>(
      await app.request("/api/v1/boards", sessionInit(ownerCookie, "POST", { name: "Shared" })),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/tasks",
        sessionInit(ownerCookie, "POST", { title: "Changed", boardId: board.id }),
      ),
    );
    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/tokens", sessionInit(ownerCookie, "POST", { name: "agent" })),
    );
    const changed = await app.request(`/api/v1/tasks/${task.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ priority: "high" }),
    });
    expect(changed.status).toBe(200);
    const created = await app.request(
      "/api/v1/users",
      sessionInit(ownerCookie, "POST", {
        username: "blair",
        email: "blair@example.com",
        password: "blair password",
        role: "member",
      }),
    );
    expect(created.status).toBe(201);
    const { cookie: blairCookie } = await login("blair", "blair password");
    const settings = await json<SettingsBody>(
      await app.request("/api/v1/settings", { headers: { Cookie: blairCookie } }),
    );
    expect(settings.personal.timezone).toBe("Europe/Berlin");
    expect(
      (
        await json<{ total: number }>(
          await app.request("/api/v1/agent-changes", { headers: { Cookie: blairCookie } }),
        )
      ).total,
    ).toBe(0);
    const readTask = await json<{ agentChanged: boolean }>(
      await app.request(`/api/v1/tasks/${task.id}`, { headers: { Cookie: blairCookie } }),
    );
    expect(readTask.agentChanged).toBe(false);
    // The owner still sees the change.
    const ownerTask = await json<{ agentChanged: boolean }>(
      await app.request(`/api/v1/tasks/${task.id}`, { headers: { Cookie: ownerCookie } }),
    );
    expect(ownerTask.agentChanged).toBe(true);
  });

  it("uses the browser zone when accepting an invite", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const linkRes = await app.request(
      "/api/v1/users/links",
      sessionInit(cookie, "POST", { kind: "invite", role: "member" }),
    );
    const link = await json<{ path: string }>(linkRes);
    const token = link.path.slice(link.path.indexOf("#") + 1);
    const accepted = await app.request("/api/v1/auth/link/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({
        token,
        username: "newbie",
        email: "newbie@example.com",
        password: "correct horse",
        timezone: "America/New_York",
      }),
    });
    expect(accepted.status).toBe(200);
    const acceptedCookie = (accepted.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const settings = await json<SettingsBody>(
      await app.request("/api/v1/settings", { headers: { Cookie: acceptedCookie } }),
    );
    expect(settings.personal.timezone).toBe("America/New_York");
    expect(settings.shared.timezone).toBe("UTC");
  });

  it("lets an API key use and read its owner's settings", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    await app.request(
      "/api/v1/settings",
      sessionInit(cookie, "PATCH", { personal: { timezone: "Asia/Tokyo", timeFormat: "24h" } }),
    );
    const first = await json<{ id: string }>(
      await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: "First" })),
    );
    const second = await json<{ id: string }>(
      await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: "Second" })),
    );
    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "key" })),
    );
    const keyHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const read = await app.request("/api/v1/settings", { headers: { Authorization: `Bearer ${token}` } });
    expect(await json<SettingsBody>(read)).toMatchObject({
      personal: { timezone: "Asia/Tokyo", timeFormat: "24h", defaultBoardId: first.id },
    });

    const star = await app.request(`/api/v1/boards/${second.id}/star`, {
      method: "POST",
      headers: keyHeaders,
      body: JSON.stringify({ starred: true }),
    });
    expect(star.status).toBe(403);
    const keyBoards = await json<{ id: string; starred: boolean }[]>(
      await app.request("/api/v1/boards", { headers: { Authorization: `Bearer ${token}` } }),
    );
    expect(keyBoards.map((board) => board.id)).toEqual([first.id, second.id]);
    expect(keyBoards.every((board) => !board.starred)).toBe(true);
    const setDefault = await app.request(`/api/v1/boards/${second.id}/default`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(setDefault.status).toBe(403);
    const ownerSettings = await json<SettingsBody>(
      await app.request("/api/v1/settings", { headers: { Cookie: cookie } }),
    );
    expect(ownerSettings.personal.defaultBoardId).toBe(first.id);

    const created = await app.request("/api/v1/tasks", {
      method: "POST",
      headers: keyHeaders,
      body: JSON.stringify({ title: "Typed", boardId: first.id, dueAt: "2026-12-30T10:00" }),
    });
    expect(created.status).toBe(201);
    expect((await json<{ dueAt: string }>(created)).dueAt).toBe("2026-12-30T01:00:00.000Z");
  });
});
