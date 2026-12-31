import { closeDb, openDb } from "@taskboard/database";
import { useTestDb } from "@taskboard/database/testing";
import { sql } from "drizzle-orm";
import { onTestFinished } from "vitest";
import { type Ctx, createCtx, tx } from "./ctx";
import { createTestCtx, testDb } from "./testing";

/**
 * For tests: two writes that meet at an exact point. One stays open, locks and all, until Postgres says
 * that the other one waits for it, so nothing depends on how fast anything is.
 */

const waiters = new WeakMap<Ctx, Ctx>();

/** A context on a pool with enough connections, and a second pool for the one that has to wait. */
export async function racingCtx(overrides: Partial<Ctx> = {}): Promise<Ctx> {
  const { url } = await useTestDb();
  const open = async (name: string) => {
    const db = await openDb(`${url}?application_name=${name}`, {
      max: 10,
      skipMigrations: true,
      allowExitOnIdle: true,
    });
    onTestFinished(() => closeDb(db));
    return db;
  };
  const ctx = await createTestCtx({ ...overrides, db: await open("first") });
  waiters.set(ctx, createCtx({ ...ctx, db: await open("waiter") }));
  return ctx;
}

export const waiterOf = (ctx: Ctx): Ctx => waiters.get(ctx) ?? ctx;

/** Runs `write` in a transaction and keeps that open, locks and all, until `commit`. */
export async function hold(ctx: Ctx, write: (ctx: Ctx) => Promise<unknown>) {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let done: Promise<void> = Promise.resolve();
  const pid = await new Promise<number>((written, failed) => {
    done = tx(ctx, async (ctx) => {
      await write(ctx);
      const { rows } = await testDb(ctx).execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      written(rows[0]?.pid ?? 0);
      await finished;
    });
    done.catch(failed);
  });
  return {
    pid,
    commit: async () => {
      finish();
      await done;
    },
  };
}

export type Outcome = { value?: unknown; error?: unknown };

export const settle = (promise: Promise<unknown>): Promise<Outcome> =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** Resolves once the waiter waits for a lock of the session `pid`. */
export async function untilWaiting(ctx: Ctx, pid: number): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const { rows } = await testDb(ctx).execute(
      sql`select 1 from pg_stat_activity where datname = current_database()
        and application_name = 'waiter' and ${pid}::int = any(pg_blocking_pids(pid))`,
    );
    if (rows.length) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("nobody waits for that lock");
}

/** Starts `second` while the transaction of `first` is open, and commits that once `second` waits. */
export async function race(
  ctx: Ctx,
  first: (ctx: Ctx) => Promise<unknown>,
  second: (ctx: Ctx) => Promise<unknown>,
  whileWaiting: () => Promise<unknown> = async () => {},
): Promise<Outcome> {
  const held = await hold(ctx, first);
  const outcome = settle(second(waiterOf(ctx)));
  try {
    await untilWaiting(ctx, held.pid);
    await whileWaiting();
  } finally {
    await held.commit();
  }
  return await outcome;
}
