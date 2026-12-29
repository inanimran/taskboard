import { closeDb, openDb } from "@taskboard/database";
import { useTestDb } from "@taskboard/database/testing";
import { sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { emitChange, StartOver, tx } from "./ctx";
import { createTestCtx, testDb } from "./testing";

const change = (id: string) => ({
  entity: "task" as const,
  id,
  boardId: null,
  action: "update",
});

describe("createTestCtx", () => {
  it("awaits a ready test context and applies overrides", async () => {
    const ctx = await createTestCtx({ actor: "alice", tz: "Europe/London" });
    expect(ctx.actor).toBe("alice");
    expect(ctx.tz).toBe("Europe/London");
  });
});

describe("onError", () => {
  it("sends listener failures to onError instead of console.error", async () => {
    const errors: { message: string; err: unknown }[] = [];
    const boom = new Error("listener boom");
    const ctx = await createTestCtx({
      onChange: () => {
        throw boom;
      },
      onError: (message, err) => errors.push({ message, err }),
    });

    emitChange(ctx, change("t1"));

    expect(errors).toEqual([{ message: "[onChange] listener failed", err: boom }]);
  });
});

describe("tx", () => {
  it("delivers events only after the outermost commit, in order", async () => {
    const events: string[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event.id) });

    await tx(ctx, async (ctx) => {
      emitChange(ctx, change("one"));
      expect(events).toEqual([]);
      emitChange(ctx, change("two"));
      expect(events).toEqual([]);
    });

    expect(events).toEqual(["one", "two"]);
  });

  it("drops events from a rolled-back transaction and from a rolled-back savepoint", async () => {
    const events: string[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event.id) });

    await expect(
      tx(ctx, async (ctx) => {
        emitChange(ctx, change("rolled-back"));
        throw new Error("outer boom");
      }),
    ).rejects.toThrow("outer boom");
    expect(events).toEqual([]);

    await tx(ctx, async (ctx) => {
      emitChange(ctx, change("outer-one"));
      await expect(
        tx(ctx, async (ctx) => {
          emitChange(ctx, change("inner"));
          throw new Error("inner boom");
        }),
      ).rejects.toThrow("inner boom");
      emitChange(ctx, change("outer-two"));
    });
    expect(events).toEqual(["outer-one", "outer-two"]);
  });

  it("keeps the outer transaction usable after a caught nested error", async () => {
    const events: string[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event.id) });

    await tx(ctx, async (ctx) => {
      emitChange(ctx, change("outer"));
      try {
        await tx(ctx, async (ctx) => {
          await testDb(ctx).execute("select 1");
          emitChange(ctx, change("inner"));
          throw new Error("inner boom");
        });
      } catch {
        // The outer transaction continues after the savepoint rolls back.
      }
      const rows = await testDb(ctx).execute<{ n: number }>("select 1 as n");
      expect(rows.rows[0]?.n).toBe(1);
      emitChange(ctx, change("after"));
    });

    expect(events).toEqual(["outer", "after"]);
  });

  it("runs transactions side by side", async () => {
    const { url } = await useTestDb();
    const db = await openDb(url, { max: 6, skipMigrations: true, allowExitOnIdle: true });
    onTestFinished(() => closeDb(db));
    const ctx = await createTestCtx({ db });
    let secondDone = () => {};
    const second = new Promise<void>((resolve) => {
      secondDone = resolve;
    });
    // The first one can only finish when the second one ran while it was open.
    await Promise.all([tx(ctx, () => second), tx(ctx, async () => secondDone())]);
  });

  it("starts over many times when the data changed, then gives up", async () => {
    const events: string[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event.id) });
    let runs = 0;
    const failing = (times: number) =>
      tx(ctx, async (ctx) => {
        runs += 1;
        emitChange(ctx, change(`run ${runs}`));
        if (runs <= times) await tx(ctx, () => Promise.reject(new StartOver()));
        return runs;
      });

    expect(await failing(8)).toBe(9);
    expect(events).toEqual(["run 9"]);
    runs = 0;
    await expect(failing(1_000)).rejects.toThrow(StartOver);
    expect(runs).toBeLessThan(50);
    expect(events).toEqual(["run 9"]);
  }, 15_000);

  it("retries a deadlock a few times, and a lock it did not get in time not at all", async () => {
    const ctx = await createTestCtx();
    const runsOf = async (code: string) => {
      let runs = 0;
      const failing = tx(ctx, async () => {
        runs += 1;
        throw Object.assign(new Error("database"), { code });
      });
      await expect(failing).rejects.toThrow("database");
      return runs;
    };
    expect(await runsOf("40P01")).toBe(4);
    expect(await runsOf("55P03")).toBe(1);
    const timeout = await tx(ctx, (ctx) => testDb(ctx).execute(sql`show lock_timeout`));
    expect(timeout.rows).toEqual([{ lock_timeout: "8s" }]);
  });

  it("does not run again after an ordinary error", async () => {
    const ctx = await createTestCtx();
    let runs = 0;
    const failing = tx(ctx, async () => {
      runs += 1;
      throw new Error("boom");
    });
    await expect(failing).rejects.toThrow("boom");
    expect(runs).toBe(1);
  });
});
