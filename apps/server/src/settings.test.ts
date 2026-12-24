import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp } from "./test-util";

describe("settings events", () => {
  it("publishes a setting change event only after a real change", async () => {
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
      expect((await json<{ timezone: string }>(changed)).timezone).toBe("Europe/Berlin");
      expect(observed).toEqual([{ entity: "setting", id: "settings", boardId: null, action: "updated" }]);

      const same = await app.request(
        "/api/v1/settings",
        sessionInit(cookie, "PATCH", { timezone: "Europe/Berlin" }),
      );
      expect(same.status).toBe(200);
      expect(observed).toHaveLength(1);

      const empty = await app.request("/api/v1/settings", sessionInit(cookie, "PATCH", {}));
      expect(empty.status).toBe(200);
      expect(observed).toHaveLength(1);
    } finally {
      unsubscribe();
    }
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
      app.request("/api/v1/settings", sessionInit(cookie, "PATCH", { defaultStages: stages }));
    const create = () => {
      const init = sessionInit(cookie, "POST", { name: "Fresh" });
      return app.request("/api/v1/boards", {
        ...init,
        headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": "fresh-1" },
      });
    };

    expect((await patch([])).status).toBe(400);
    const patched = await patch(defaultStages);
    expect(patched.status).toBe(200);
    expect(await json<object>(patched)).toMatchObject({ defaultStages });
    const read = await app.request("/api/v1/settings", { headers: { Cookie: cookie } });
    expect(await json<object>(read)).toMatchObject({ defaultStages });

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
