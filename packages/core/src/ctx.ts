import { AsyncLocalStorage } from "node:async_hooks";
import { type Db, dbErrorCode } from "@taskboard/database";
import { assertMayWrite, lockUsers, sharedAccessLocks, type User, type UserRole } from "@taskboard/platform";
import { sql } from "drizzle-orm";
import { plainDbOf, type ServerDb, serverDb, type WorkspaceDb, workspaceDb } from "./workspaceDb";
import { WRITE_WAIT_MS, withWriteSlot } from "./writeSlots";

export type ChangeAudience = {
  roles?: readonly UserRole[];
  userIds?: readonly string[];
  /** True when only browser sessions, never API keys, may receive the event. */
  sessionsOnly?: boolean;
};

export type ChangeEvent = {
  entity:
    | "board"
    | "stage"
    | "label"
    | "property"
    | "task"
    | "comment"
    | "setting"
    | "user"
    /** A person's place in a workspace, or its name, address or archived state; see `docs/dev/api.md`. */
    | "workspace"
    | "user_link"
    | "token";
  id: string;
  boardId: string | null;
  /** The task's previous board when a change moved it to another board. */
  fromBoardId?: string | null;
  action: string;
  /** Who may receive this event; absent means every signed-in stream. */
  audience?: ChangeAudience;
  /** Client id (X-Taskboard-Client) of the request that caused the change, when present. */
  origin?: string;
};

/** The workspace a request works in. */
export type CtxWorkspace = {
  id: string;
  slug: string;
  name: string;
  /** Its time zone: all-day reminders and repeating task rules. */
  timezone: string;
};

export type Ctx = {
  /** The database as this workspace sees it; every query stays inside the workspace. */
  readonly ws: WorkspaceDb;
  /** Accounts and their own settings, which belong to no workspace. Not limited to this one. */
  readonly server: ServerDb;
  readonly workspace: CtxWorkspace;
  actor: string;
  /** The account behind `actor`; null for system work such as reminders. */
  userId: string | null;
  /** The signed-in session's role; null for API keys and system work. */
  role: UserRole | null;
  /** The API key the request came with; it must still work when a write starts. */
  keyId?: string;
  /** The scope that Idempotency-Keys belong to; defaults to actor. */
  idempotencyScope?: string;
  now(): Date;
  /** The caller's own time zone: days, due filters, sorting and typed times. */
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

/** Makes a context; also from an existing one, to work in another workspace or on another connection. */
export function createCtx({ db, ...input }: Omit<Ctx, "ws" | "server"> & { db: Db }): Ctx {
  // A query on a ctx from outside the transaction would run beside it, and stay when it is undone.
  const mayRun = () => {
    const open = activeTx.getStore();
    if (open && !open.dbs.has(db)) throw outsideTransactionError("A query");
  };
  return {
    ...input,
    ws: workspaceDb(db, input.workspace.id, mayRun),
    server: serverDb(db, mayRun),
  };
}

/** The server's own work in the same workspace, also when whoever `ctx` is for may no longer write. */
export function asServer(ctx: Ctx): Ctx {
  const { keyId: _keyId, idempotencyScope: _scope, ...rest } = ctx;
  return createCtx({ ...rest, db: plainDbOf(ctx.ws), actor: "system", userId: null, role: null });
}

/** The plain database, only to hand to @taskboard/platform, which owns accounts, sessions and keys. */
export function accountsDb(ctx: Ctx): Db {
  return plainDbOf(ctx.ws);
}

/** Locks accounts until the transaction ends and returns them as they are now. */
export async function lockAccounts(ctx: Ctx, ids: string[]): Promise<Map<string, User>> {
  txLocks(ctx, "lockAccounts");
  return await lockUsers(accountsDb(ctx), ids);
}

/** What a transaction has locked so far; kept by `services/locks.ts`. */
export type TxLocks = {
  boards: boolean;
  tasks: boolean;
  /** Tasks an earlier run found too late to lock them in order; the first lock takes them along. */
  known: ReadonlySet<string>;
};

type TxState = {
  pending: ChangeEvent[];
  readOnly: boolean;
  locks: TxLocks;
  /** The transaction and its savepoints, the only databases to use while it is open. */
  dbs: WeakSet<Db>;
};
const txStates = new WeakMap<Ctx, TxState>();
const activeTx = new AsyncLocalStorage<TxState>();

const MAX_RETRIES = 3;
const RETRY_PAUSE_MS = 50;
/**
 * Serialization failure, deadlock, and a reference to a row that was deleted for good meanwhile.
 * None of them wrote anything, and running again sees what the other change left.
 */
const RETRY_CODES = new Set(["40001", "40P01", "23503"]);

/** Starting over is cheap and says nothing about the next run, so it may happen more often. */
const MAX_STARTS_OVER = 30;
const START_OVER_TOTAL_MS = 8_000;
const START_OVER_PAUSE_MS = 10;
const START_OVER_MAX_PAUSE_MS = 250;

/** Makes the outermost `tx` start over: what it chose to lock turned out to be wrong or incomplete. */
export class StartOver extends Error {
  readonly code = "40001";

  /** `taskIds` are tasks the next run locks from the start. */
  constructor(readonly taskIds: string[] = []) {
    super("The data changed while waiting for it");
    this.name = "StartOver";
  }
}

const randomPause = (upToMs: number) => new Promise((resolve) => setTimeout(resolve, Math.random() * upToMs));

function outsideTransactionError(operation: string): Error {
  return new Error(
    `${operation} used a ctx from outside the active transaction; use the ctx passed to the callback`,
  );
}

/** The write transaction `ctx` belongs to, or undefined when it belongs to none. */
function writeStateOf(ctx: Ctx, operation: string): TxState | undefined {
  const state = txStates.get(ctx);
  if (state?.readOnly) throw new Error(`${operation} cannot run inside a read-only snapshot`);
  if (!state && activeTx.getStore()) throw outsideTransactionError(operation);
  return state;
}

/** The locks of the write transaction `ctx` belongs to; a lock taken outside one is gone at once. */
export function txLocks(ctx: Ctx, operation: string): TxLocks {
  const state = writeStateOf(ctx, operation);
  if (!state) throw new Error(`${operation} needs a transaction`);
  return state.locks;
}

function notify(ctx: Ctx, event: ChangeEvent): void {
  const tagged = ctx.origin && event.origin === undefined ? { ...event, origin: ctx.origin } : event;
  // The caller's listener turns `audience` into the hub's own filter; it never reaches the wire.
  try {
    ctx.onChange?.(tagged);
  } catch (err) {
    try {
      if (ctx.onError) ctx.onError("[onChange] listener failed", err);
      else console.error("[onChange] listener failed", err);
    } catch {
      // A failing error reporter must not fail the write.
    }
  }
}

/** Records a change for the context's listener, deferring delivery until the transaction commits. */
export function emitChange(ctx: Ctx, event: ChangeEvent): void {
  const state = writeStateOf(ctx, "emitChange");
  if (state) state.pending.push(event);
  else notify(ctx, event);
}

/** The plain database behind `ctx`, once it is certain that `ctx` names the workspace it is for. */
function databaseOf(ctx: Ctx): Db {
  if (ctx.workspace.id !== ctx.ws.workspaceId) {
    throw new Error("Change the workspace of a ctx with createCtx, not by copying it");
  }
  return plainDbOf(ctx.ws);
}

async function runBound<T>(ctx: Ctx, txDb: Db, state: TxState, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  state.dbs.add(txDb);
  const inner = createCtx({ ...ctx, db: txDb });
  txStates.set(inner, state);
  try {
    return await fn(inner);
  } finally {
    txStates.delete(inner);
  }
}

/**
 * Runs `fn` in a transaction; the callback receives a context bound to that transaction. Nested
 * calls use savepoints, and change events are delivered only after the outermost commit succeeds.
 *
 * It first makes sure that whoever `ctx` works for may still write here, however long ago the request
 * was let in, and keeps it that way until the commit (see `accessLocks.ts` in @taskboard/platform).
 *
 * Transactions run side by side, so `fn` locks what it decides on before it reads it (see
 * `services/locks.ts`). When two of them block each other the outermost one runs again from the
 * start, so `fn` must not keep anything outside itself. A lock that is not granted in time fails the
 * write at once, since waiting again would hold up everybody else.
 */
export async function tx<T>(ctx: Ctx, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  const existing = writeStateOf(ctx, "tx");
  if (existing) {
    const checkpoint = existing.pending.length;
    try {
      return await databaseOf(ctx).transaction((txDb) => runBound(ctx, txDb, existing, fn));
    } catch (err) {
      existing.pending.length = checkpoint;
      throw err;
    }
  }

  const known = new Set<string>();
  const started = Date.now();
  let retries = 0;
  let startsOver = 0;
  for (;;) {
    const state: TxState = {
      dbs: new WeakSet(),
      pending: [],
      readOnly: false,
      locks: { boards: false, tasks: false, known },
    };
    const run = async (txDb: Db): Promise<T> => {
      const access = { workspaceId: ctx.workspace.id, userId: ctx.userId, keyId: ctx.keyId };
      const setTimeout = sql.raw(`set local lock_timeout = ${WRITE_WAIT_MS}`);
      await txDb.execute(sql`${setTimeout}; ${sharedAccessLocks(access)}`);
      await assertMayWrite(txDb, access);
      return await runBound(ctx, txDb, state, fn);
    };
    let result: T;
    try {
      result = await withWriteSlot(databaseOf(ctx), ctx.workspace.id, () =>
        activeTx.run(state, () => databaseOf(ctx).transaction(run, { isolationLevel: "read committed" })),
      );
    } catch (err) {
      if (err instanceof StartOver) {
        if (startsOver >= MAX_STARTS_OVER || Date.now() - started >= START_OVER_TOTAL_MS) throw err;
        for (const id of err.taskIds) known.add(id);
        await randomPause(Math.min(START_OVER_PAUSE_MS * 2 ** startsOver, START_OVER_MAX_PAUSE_MS));
        startsOver += 1;
        continue;
      }
      if (retries >= MAX_RETRIES || !RETRY_CODES.has(dbErrorCode(err) ?? "")) throw err;
      retries += 1;
      await randomPause(RETRY_PAUSE_MS * retries);
      continue;
    }
    activeTx.exit(() => {
      for (const event of state.pending) notify(ctx, event);
    });
    return result;
  }
}

/**
 * Runs the queries of one read against a single moment in time, so a change that commits between
 * two of them cannot show up in only half the answer. Inside a transaction it just runs `fn`.
 */
export async function snapshot<T>(ctx: Ctx, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  if (txStates.has(ctx)) return await fn(ctx);
  if (activeTx.getStore()) throw outsideTransactionError("snapshot");
  const state: TxState = {
    dbs: new WeakSet(),
    pending: [],
    readOnly: true,
    locks: { boards: false, tasks: false, known: new Set() },
  };
  return await activeTx.run(state, () =>
    databaseOf(ctx).transaction((txDb) => runBound(ctx, txDb, state, fn), {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    }),
  );
}
