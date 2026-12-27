import { type Db, openDb } from "@taskboard/database";
import { ensureAgentSeenAt } from "./settings";

export type ChangeEvent = {
  entity: "board" | "stage" | "label" | "property" | "task" | "comment" | "setting";
  id: string;
  boardId: string | null;
  /** The task's previous board when a change moved it to another board. */
  fromBoardId?: string | null;
  action: string;
  /** Client id (X-Taskboard-Client) of the request that caused the change, when present. */
  origin?: string;
};

export type Ctx = {
  db: Db;
  actor: string;
  /** The scope that Idempotency-Keys belong to; defaults to actor. */
  idempotencyScope?: string;
  now(): Date;
  tz: string;
  /** Client id (X-Taskboard-Client) of the current request; attached to every emitted event. */
  origin?: string;
  /** Public origin of the server for links in prompt text (e.g. https://tasks.example). */
  baseUrl?: string;
  /** Called after transactions commit, so the server can turn changes into SSE events. */
  onChange?: (e: ChangeEvent) => void;
  /** Called instead of console.error when a listener fails; the server sends this to its log. */
  onError?: (message: string, err: unknown) => void;
};

/** An in-memory context for tests; callers may override any field, e.g. `tz` or a fixed clock. */
export function createTestCtx(overrides: Partial<Ctx> = {}): Ctx {
  const db = overrides.db ?? openDb(":memory:");
  const ctx: Ctx = { actor: "test", now: () => new Date(), tz: "UTC", ...overrides, db };
  ensureAgentSeenAt(db, ctx.now().toISOString());
  return ctx;
}

type TxState = { depth: number; pending: ChangeEvent[] };
const txStates = new WeakMap<Ctx, TxState>();

function notify(ctx: Ctx, event: ChangeEvent): void {
  const tagged = ctx.origin && event.origin === undefined ? { ...event, origin: ctx.origin } : event;
  try {
    ctx.onChange?.(tagged);
  } catch (err) {
    if (ctx.onError) ctx.onError("[onChange] listener failed", err);
    else console.error("[onChange] listener failed", err);
  }
}

/** Records a change for the context's listener, deferring delivery until the transaction commits. */
export function emitChange(ctx: Ctx, event: ChangeEvent): void {
  const state = txStates.get(ctx);
  if (state && state.depth > 0) {
    state.pending.push(event);
    return;
  }
  notify(ctx, event);
}

/**
 * Runs `fn` inside a better-sqlite3 transaction. Nested calls reuse the outer transaction through
 * savepoints, and queued change events are delivered only after the outermost commit succeeds.
 */
export function tx<T>(ctx: Ctx, fn: () => T): T {
  let state = txStates.get(ctx);
  if (!state) {
    state = { depth: 0, pending: [] };
    txStates.set(ctx, state);
  }
  const outer = state.depth === 0;
  const checkpoint = state.pending.length;
  state.depth += 1;
  let result: T;
  try {
    const run = ctx.db.$client.transaction(() => fn());
    result = outer ? run.immediate() : run();
  } catch (err) {
    state.depth -= 1;
    state.pending.length = checkpoint;
    throw err;
  }
  state.depth -= 1;
  if (outer) {
    const events = state.pending.splice(0);
    for (const event of events) notify(ctx, event);
  }
  return result;
}
