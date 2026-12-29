import { describe, expect, it } from "vitest";
import { addAccount, json, sessionInit, setupApp, WS } from "./test-util";

describe("settings events", () => {
  it("publishes personal and shared change events only after a real change", async () => {
    const { app, events, login } = await setupApp();
    const { cookie } = await login();
    const observed: unknown[] = [];
    const unsubscribe = events.subscribe((event) => {
      if (!("type" in event) && event.entity === "setting") observed.push(event);
    });
    try {
      const changed = await app.request(
        "/api/v1/settings",
        sessionInit(cookie, "PATCH", { timezone: "Europe/Berlin" }),
      );
      expect(changed.status).toBe(200);
      expect(await json(changed)).toEqual({ timezone: "Europe/Berlin", timeFormat: "auto" });
      expect(observed).toEqual([{ entity: "setting", id: "personal", boardId: null, action: "updated" }]);

      const same = await app.request(
        "/api/v1/settings",
        sessionInit(cookie, "PATCH", { timezone: "Europe/Berlin" }),
      );
      expect(same.status).toBe(200);
      expect(observed).toHaveLength(1);

      const empty = await app.request("/api/v1/workspaces/main/settings", sessionInit(cookie, "PATCH", {}));
      expect(empty.status).toBe(200);
      expect(observed).toHaveLength(1);

      const shared = await app.request(
        "/api/v1/workspaces/main/settings",
        sessionInit(cookie, "PATCH", { shared: { timezone: "Asia/Tokyo" } }),
      );
      expect(shared.status).toBe(200);
      expect(observed).toHaveLength(2);
      expect(observed[1]).toMatchObject({ entity: "setting", id: "shared", action: "updated" });
    } finally {
      unsubscribe();
    }
  });

  it("lets members change only their own settings", async () => {
    const { app, db, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    await addAccount(db, "member", "member password");
    const memberLogin = await login("member", "member password");
    const denied = await app.request(
      "/api/v1/workspaces/main/settings",
      sessionInit(memberLogin.cookie, "PATCH", {
        shared: { defaultStages: [{ name: "Todo", color: null }] },
      }),
    );
    expect(denied.status).toBe(403);
    const own = await app.request(
      "/api/v1/settings",
      sessionInit(memberLogin.cookie, "PATCH", { timeFormat: "24h" }),
    );
    expect(own.status).toBe(200);
    expect(await json(own)).toMatchObject({ timeFormat: "24h" });
    const sharedRead = await app.request("/api/v1/workspaces/main/settings", {
      headers: { Cookie: ownerCookie },
    });
    expect(
      (await json<{ shared: { defaultStages: unknown[] } }>(sharedRead)).shared.defaultStages,
    ).toHaveLength(3);
  });

  it("never lets an API key change settings", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name: "key" })),
    );
    for (const [path, body] of [
      ["/api/v1/settings", { timezone: "Asia/Tokyo" }],
      [`${WS}/settings`, { personal: { defaultBoardId: null } }],
      [`${WS}/settings`, { shared: { timezone: "Asia/Tokyo" } }],
    ] as const) {
      const res = await app.request(path, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(403);
    }
    const read = await app.request("/api/v1/workspaces/main/settings", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(read.status).toBe(200);
    expect((await json<{ personal: { timezone: string } }>(read)).personal.timezone).toBe("UTC");
  });
});

describe("default stages", () => {
  it("gives new boards the stages from the settings, and a retry the same board", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const defaultStages = [
      { name: "Todo", color: null },
      { name: "Shipped", color: "#3e9e5f" },
    ];
    const patch = (stages: unknown) =>
      app.request(
        "/api/v1/workspaces/main/settings",
        sessionInit(cookie, "PATCH", { shared: { defaultStages: stages } }),
      );
    const create = () => {
      const init = sessionInit(cookie, "POST", { name: "Fresh" });
      return app.request("/api/v1/workspaces/main/boards", {
        ...init,
        headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": "fresh-1" },
      });
    };

    expect((await patch([])).status).toBe(400);
    const patched = await patch(defaultStages);
    expect(patched.status).toBe(200);
    expect(await json<{ shared: object }>(patched)).toMatchObject({ shared: { defaultStages } });
    const read = await app.request("/api/v1/workspaces/main/settings", { headers: { Cookie: cookie } });
    expect(await json<{ shared: object }>(read)).toMatchObject({ shared: { defaultStages } });

    const created = await create();
    expect(created.status).toBe(201);
    const board = await json<{ id: string; stages: { name: string; color: string | null }[] }>(created);
    expect(board.stages.map(({ name, color }) => ({ name, color }))).toEqual(defaultStages);

    await patch([{ name: "Other", color: null }]);
    const again = await create();
    expect(again.status).toBe(201);
    expect(await json<object>(again)).toMatchObject({ id: board.id, stages: defaultStages });
  });
});

it("labels personal time format and default board setting events", async () => {
  const { app, events, login } = await setupApp();
  const { cookie } = await login();
  await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "First" }));
  const second = await json<{ id: string }>(
    await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Second" })),
  );
  const observed: string[] = [];
  const unsubscribe = events.subscribe((event) => {
    if (!("type" in event) && event.entity === "setting" && event.id === "personal") {
      observed.push(event.action);
    }
  });
  try {
    expect(
      (await app.request("/api/v1/settings", sessionInit(cookie, "PATCH", { timeFormat: "24h" }))).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          "/api/v1/workspaces/main/settings",
          sessionInit(cookie, "PATCH", { personal: { defaultBoardId: second.id } }),
        )
      ).status,
    ).toBe(200);
    expect(observed).toEqual(["timeFormat", "defaultBoard"]);
  } finally {
    unsubscribe();
  }
});
