import { type Ctx, createBoard, createTask, deleteTask } from "@taskboard/core";
import { createTestCtx } from "@taskboard/core/testing";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { bootstrapUser, createInvite } from "@taskboard/platform";
import { afterEach, describe, expect, it } from "vitest";
import { EventHub, type HubEvent } from "./events";
import { configureLogging } from "./log";
import { startReminderLoop } from "./reminders";
import { workspaceIdOf } from "./test-util";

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

  it("works in every workspace, also after one that fails, and leaves an archived one as it is", async () => {
    const records: Record<string, unknown>[] = [];
    const write = (line: string) => records.push(JSON.parse(line) as Record<string, unknown>);
    configureLogging({ level: "debug", format: "json", write });
    const { db } = await useTestDb();
    const contexts: Ctx[] = [];
    const taskOf = new Map<string, string>();
    for (const [index, id] of ["broken", "fine", "archived"].entries()) {
      const workspace = { id, slug: id, name: id, timezone: "UTC" };
      const ctx = await createTestCtx({ db, workspace, now: () => new Date("2026-11-01T00:00:00.000Z") });
      const board = await createBoard(ctx, { name: "Board" });
      const due = { dueAt: "2026-12-27T16:00:00.000Z", remindOffset: 0 };
      taskOf.set(id, (await createTask(ctx, { boardId: board.id, title: "Due", ...due })).id);
      await deleteTask(ctx, (await createTask(ctx, { boardId: board.id, title: "Old trash" })).id);
      const createdAt = new Date(Date.UTC(2026, 0, index + 1)).toISOString();
      const archivedAt = id === "archived" ? "2026-12-01T00:00:00.000Z" : null;
      const archived = archivedAt ? `'${archivedAt}'` : "null";
      await db.execute(
        `update workspaces set created_at = '${createdAt}', archived_at = ${archived} where id = '${id}'`,
      );
      contexts.push(ctx);
    }
    await db.execute(
      "create function refuse() returns trigger language plpgsql as $$ begin raise exception 'broken'; end $$",
    );
    await db.execute(
      "create trigger refuse before delete on tasks for each row when (old.workspace_id = 'broken') execute function refuse()",
    );
    class BrokenHub extends EventHub {
      override publish(...args: Parameters<EventHub["publish"]>) {
        const [event] = args;
        if ("type" in event && event.type === "reminder" && event.task.id === taskOf.get("broken")) {
          throw new Error("broken");
        }
        super.publish(...args);
      }
    }
    const events = new BrokenHub();
    const reminded: string[] = [];
    events.subscribe((event) => {
      if ("type" in event && event.type === "reminder") reminded.push(event.task.id);
    });
    const logged = (msg: string) =>
      records
        .filter((record) => record.msg === msg)
        .map((record) => `${record.component} ${record.workspaceId}`)
        .sort();
    const stop = startReminderLoop({ db, now: () => new Date("2026-12-27T16:05:00.000Z"), events });
    try {
      await waitUntil(() => logged("failed").length === 2 && logged("purged 1 rows").length === 1);
    } finally {
      await stop();
    }
    expect(logged("failed")).toEqual(["reminders broken", "trash broken"]);
    expect(logged("purged 1 rows")).toEqual(["trash fine"]);
    expect(reminded).toEqual([taskOf.get("fine")]);
    const [archived] = contexts.slice(-1);
    const left = await archived?.ws.select().from(schema.tasks);
    expect(left).toHaveLength(2);
    expect(left?.find((task) => task.title === "Due")).toMatchObject({ remindedAt: null });
  });

  it("does nothing before there is a workspace", async () => {
    const lines: string[] = [];
    configureLogging({ level: "error", format: "json", write: (line) => lines.push(line) });
    const { db } = await useTestDb();
    await startReminderLoop({ db, now: () => new Date(), events: new EventHub() })();
    expect(lines).toEqual([]);
  });

  it("purges old links on the session tick", async () => {
    const { db } = await useTestDb();
    const owner = await bootstrapUser(
      db,
      { username: "root", email: "owner@example.com", password: "owner password" },
      { cost: 2 ** 10 },
    );
    if (!owner) throw new Error("owner missing");
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const { record } = await createInvite(db, { workspaceId: await workspaceIdOf(db), role: "member" }, old, {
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
        found = (await db.select().from(schema.workspaceInvites)).some((row) => row.id === record.id);
        if (!found) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(found).toBe(false);
    } finally {
      await stop();
    }
  }, 10_000);
});
