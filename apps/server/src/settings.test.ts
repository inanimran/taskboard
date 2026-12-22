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
