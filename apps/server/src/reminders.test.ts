import { createBoard, createTask } from "@taskboard/core";
import { createTestCtx } from "@taskboard/core/testing";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { bootstrapUser, createUserLink } from "@taskboard/platform";
import { afterEach, describe, expect, it } from "vitest";
import { EventHub, type HubEvent } from "./events";
import { configureLogging } from "./log";
import { startReminderLoop } from "./reminders";

async function waitUntil(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(() => {
  configureLogging({ level: "error", format: "text", write: () => {} });
});

describe("reminder loop", () => {
  it("logs a database failure and fires the reminder on the next tick", async () => {
    const lines: string[] = [];
    configureLogging({ level: "debug", format: "json", write: (line) => lines.push(line) });
    const records = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);

    const { db } = await useTestDb();
    const before = new Date("2026-12-27T15:00:00.000Z");
    const now = new Date("2026-12-27T16:05:00.000Z");
    const ctx = await createTestCtx({ db, actor: "test", now: () => before });
    const board = await createBoard(ctx, { name: "Board" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Due",
      dueAt: "2026-12-27T16:00:00.000Z",
      remindOffset: 0,
    });

    const target = db as unknown as { select: (...args: unknown[]) => unknown };
    const realSelect = target.select.bind(db);
    let failNext = true;
    target.select = (...args: unknown[]) => {
      if (failNext) {
        failNext = false;
        throw new Error("database unavailable");
      }
      return realSelect(...args);
    };

    const events = new EventHub();
    const received: HubEvent[] = [];
    const unsubscribe = events.subscribe((event) => received.push(event));
    const stop = startReminderLoop({
      db,
      now: () => now,
      events,
      intervals: { reminders: 20, sessions: 3_600_000, trash: 86_400_000 },
    });
    try {
      await waitUntil(() =>
        records().some((record) => record.component === "reminders" && record.msg === "failed"),
      );
      await waitUntil(() => received.some((event) => "type" in event && event.type === "reminder"));
      const reminder = received.find((event) => "type" in event && event.type === "reminder");
      expect(reminder).toMatchObject({ type: "reminder", task: { id: task.id } });
      expect(
        records().filter((record) => record.component === "reminders" && record.msg === "failed"),
      ).toHaveLength(1);
    } finally {
      unsubscribe();
      await stop();
      target.select = realSelect;
    }
  });

  it("purges old links on the session tick", async () => {
    const { db } = await useTestDb();
    const owner = await bootstrapUser(
      db,
      { username: "owner", email: "owner@example.com", password: "owner password" },
      { cost: 2 ** 10 },
    );
    if (!owner) throw new Error("owner missing");
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const { record } = await createUserLink(db, { kind: "invite", role: "member" }, old, {
      actorId: owner.id,
    });
    const events = new EventHub();
    const stop = startReminderLoop({
      db,
      now: () => new Date(),
      events,
      intervals: { reminders: 3_600_000, sessions: 20, trash: 3_600_000 },
    });
    try {
      const deadline = Date.now() + 1_000;
      let found = true;
      while (Date.now() < deadline) {
        found = (await db.select().from(schema.userLinks)).some((row) => row.id === record.id);
        if (!found) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(found).toBe(false);
    } finally {
      await stop();
    }
  }, 10_000);
});
