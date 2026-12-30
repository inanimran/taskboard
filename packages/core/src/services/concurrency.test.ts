import { closeDb, type Db, openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import {
  addWorkspaceMember,
  createApiToken,
  leaveWorkspace,
  removeWorkspaceMember,
  revokeAnyApiToken,
  setWorkspaceArchived,
  updateUserAdmin,
  verifyApiToken,
} from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { eq, isNull, sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { type Ctx, createCtx, emitChange, snapshot, tx } from "../ctx";
import { createTestCtx, testDb } from "../testing";
import {
  archiveBoard,
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createStage,
  createTask,
  deleteBoard,
  deleteLabel,
  deleteStage,
  deleteTask,
  duplicateTask,
  ensureDefaultBoard,
  fireDueReminders,
  getTask,
  listBoards,
  listStages,
  moveTask,
  purgeTrash,
  reopenTask,
  reorderTasks,
  restoreTask,
  setDefaultBoard,
  type Task,
  undoBatch,
  updateBoard,
  updateTask,
  withIdempotency,
} from "./index";
import { lockBoards, lockSubtree, lockTask } from "./locks";

const A = schema.tasks;

const waiters = new WeakMap<Ctx, Ctx>();

/** A context on a pool with enough connections, and a second pool for the one that has to wait. */
async function setup(overrides: Partial<Ctx> = {}): Promise<Ctx> {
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

const waiterOf = (ctx: Ctx): Ctx => waiters.get(ctx) ?? ctx;

/** Runs `write` in a transaction and keeps that open, locks and all, until `commit`. */
async function hold(ctx: Ctx, write: (ctx: Ctx) => Promise<unknown>) {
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

type Outcome = { value?: unknown; error?: unknown };

const settle = (promise: Promise<unknown>): Promise<Outcome> =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** Resolves once the waiter waits for a lock of the session `pid`. */
async function untilWaiting(ctx: Ctx, pid: number): Promise<void> {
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
async function race(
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

/** The rows of a table that nobody has locked against `strength`. */
async function free(
  ctx: Ctx,
  table: typeof A | typeof schema.boards,
  strength: "update" | "no key update" | "key share" = "update",
): Promise<string[]> {
  const rows = await ctx.ws.select({ id: table.id }).from(table).for(strength, { skipLocked: true });
  return rows.map((row) => row.id);
}

/** Like `race`, and looks at the locks `second` ended up with before it commits. */
async function locksAfter<T>(
  ctx: Ctx,
  first: (ctx: Ctx) => Promise<unknown>,
  second: (ctx: Ctx) => Promise<unknown>,
  look: () => Promise<T>,
): Promise<T> {
  const held = await hold(ctx, first);
  const waiting = hold(waiterOf(ctx), second);
  try {
    await untilWaiting(ctx, held.pid);
  } finally {
    await held.commit();
  }
  const late = await waiting;
  try {
    return await look();
  } finally {
    await late.commit();
  }
}

/** Runs `second` to its end while the transaction of `first` is still open. */
async function alongside(
  ctx: Ctx,
  first: (ctx: Ctx) => Promise<unknown>,
  second: (ctx: Ctx) => Promise<unknown>,
): Promise<void> {
  const held = await hold(ctx, first);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("waited for the other transaction")), 2_000);
  });
  try {
    await Promise.race([second(ctx), late]);
  } finally {
    clearTimeout(timer);
    await held.commit();
  }
}

const codeOf = (outcome: Outcome) =>
  outcome.error instanceof ServiceError ? outcome.error.code : outcome.error;

const rowOf = async (ctx: Ctx, id: string) => (await ctx.ws.select().from(A).where(eq(A.id, id)))[0];

const liveTasks = (ctx: Ctx) => ctx.ws.select().from(A).where(isNull(A.deletedAt));

async function boardWithTasks(ctx: Ctx, count: number) {
  const board = await createBoard(ctx, { name: "Work", stages: ["Todo", "Doing", "Done"] });
  const tasks: Task[] = [];
  for (let i = 0; i < count; i++) {
    tasks.push(await createTask(ctx, { boardId: board.id, title: `Task ${i}` }));
  }
  const [todo, doing] = board.stages;
  const [a, b, c] = tasks;
  return { board, todo, doing, tasks, a, b, c } as {
    board: typeof board;
    todo: (typeof board.stages)[number];
    doing: (typeof board.stages)[number];
    tasks: Task[];
    a: Task;
    b: Task;
    c: Task;
  };
}

it("keeps two edits of different fields of one task", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const outcome = await race(
    ctx,
    (ctx) => updateTask(ctx, a.id, { title: "Renamed", dueAt: "2030-01-01", recurrence: "daily" }),
    (ctx) => updateTask(ctx, a.id, { notes: "Kept", dueAt: "2030-01-05" }),
  );
  expect(outcome.error).toBeUndefined();
  expect(await getTask(ctx, a.id)).toMatchObject({
    title: "Renamed",
    notes: "Kept",
    recurrence: "daily",
    dueAt: "2030-01-05",
  });
});

it("refuses text that is based on what somebody replaced meanwhile", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const outcome = await race(
    ctx,
    (ctx) => updateTask(ctx, a.id, { notes: "First" }),
    (ctx) => updateTask(ctx, a.id, { notes: "Second", expected: { notes: null } }),
  );
  expect(codeOf(outcome)).toBe("stale_write");
  expect((await rowOf(ctx, a.id))?.notes).toBe("First");
});

it("lets people work on different tasks of one board without waiting", async () => {
  const ctx = await setup();
  const { board, doing, a, b, c } = await boardWithTasks(ctx, 3);
  const label = await createLabel(ctx, board.id, { name: "Bug" });
  const edit = (ctx: Ctx) => updateTask(ctx, a.id, { title: "Being edited" });
  await alongside(ctx, edit, (ctx) => updateTask(ctx, b.id, { title: "Edited", notes: "@WORK-3" }));
  await alongside(ctx, edit, (ctx) => moveTask(ctx, b.id, { stageId: doing.id }));
  await alongside(ctx, edit, (ctx) => moveTask(ctx, b.id, { afterId: a.id, stageId: a.stageId }));
  await alongside(ctx, edit, (ctx) => createTask(ctx, { boardId: board.id, title: "New" }));
  await alongside(ctx, edit, (ctx) => createTask(ctx, { title: "New subtask", parentTaskId: b.id }));
  await alongside(ctx, edit, (ctx) => createComment(ctx, b.id, "Looks good"));
  await alongside(ctx, edit, (ctx) => updateTask(ctx, b.id, { dependsOn: [c.id] }));
  await alongside(ctx, edit, (ctx) => completeTask(ctx, b.id));
  await alongside(ctx, edit, (ctx) => deleteTask(ctx, c.id));
  await alongside(ctx, edit, (ctx) => updateBoard(ctx, board.id, { name: "Renamed" }));
  // A new task keeps the board's number counter until it is saved, and still blocks no edit.
  const create = (ctx: Ctx) => createTask(ctx, { boardId: board.id, title: "Being created" });
  await alongside(ctx, create, (ctx) => updateTask(ctx, a.id, { priority: "high" }));
  await alongside(ctx, create, (ctx) => bulkUpdateTasks(ctx, [a.id], { addLabelIds: [label.id] }));
  await alongside(ctx, create, (ctx) => createBoard(ctx, { name: "Other" }));
});

it("does not edit a task that was just deleted, nor delete half of an edit", async () => {
  const ctx = await setup();
  const { a, b } = await boardWithTasks(ctx, 2);
  const edited = await race(
    ctx,
    (ctx) => deleteTask(ctx, a.id),
    (ctx) => updateTask(ctx, a.id, { title: "Too late" }),
  );
  expect(codeOf(edited)).toBe("not_found");
  const deleted = await race(
    ctx,
    (ctx) => updateTask(ctx, b.id, { title: "Last words" }),
    (ctx) => deleteTask(ctx, b.id),
  );
  expect(deleted.value).toBe(true);
  expect(await rowOf(ctx, b.id)).toMatchObject({ title: "Last words", deletedAt: expect.any(String) });
});

it("never leaves a new subtask behind when its parent is deleted, completed or moved", async () => {
  const ctx = await setup();
  const { a, b, c } = await boardWithTasks(ctx, 3);
  const other = await createBoard(ctx, { name: "Other" });
  const add = (parentTaskId: string) => (ctx: Ctx) => createTask(ctx, { title: "Child", parentTaskId });
  const childOf = async (id: string) => (await ctx.ws.select().from(A).where(eq(A.parentTaskId, id))).at(-1);

  expect(codeOf(await race(ctx, (ctx) => deleteTask(ctx, a.id), add(a.id)))).toBe("not_found");
  await race(ctx, add(b.id), (ctx) => deleteTask(ctx, b.id));
  expect((await childOf(b.id))?.deletedAt).not.toBeNull();

  await race(ctx, add(c.id), (ctx) => completeTask(ctx, c.id));
  expect((await childOf(c.id))?.status).toBe("done");
  await race(ctx, add(c.id), (ctx) => moveTask(ctx, c.id, { boardId: other.id }));
  expect((await childOf(c.id))?.boardId).toBe(other.id);
  await race(ctx, (ctx) => moveTask(ctx, c.id, { boardId: b.boardId }), add(c.id));
  const children = await ctx.ws.select().from(A).where(eq(A.parentTaskId, c.id));
  expect(children).toHaveLength(3);
  expect(children.every((child) => child.boardId === b.boardId)).toBe(true);
});

it("does not let two dependencies or two moves close a circle", async () => {
  const ctx = await setup();
  const { a, b, c } = await boardWithTasks(ctx, 3);
  const depends = await race(
    ctx,
    (ctx) => updateTask(ctx, a.id, { addDependsOn: [b.id] }),
    (ctx) => updateTask(ctx, b.id, { addDependsOn: [a.id] }),
  );
  expect(codeOf(depends)).toBe("invalid");
  const moved = await race(
    ctx,
    (ctx) => moveTask(ctx, b.id, { parentTaskId: c.id }),
    (ctx) => moveTask(ctx, c.id, { parentTaskId: b.id }),
  );
  expect(codeOf(moved)).toBe("invalid");
  expect((await rowOf(ctx, c.id))?.parentTaskId).toBeNull();
});

it("does not let two changes that share no task close a longer circle", async () => {
  const ctx = await setup();
  const { tasks } = await boardWithTasks(ctx, 8);
  const [a, b, c, d, e, f, g, h] = tasks.map((task) => task.id) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  await updateTask(ctx, b, { dependsOn: [c] });
  await updateTask(ctx, d, { dependsOn: [a] });
  const depends = await race(
    ctx,
    (ctx) => updateTask(ctx, a, { dependsOn: [b] }),
    (ctx) => updateTask(ctx, c, { dependsOn: [d] }),
  );
  expect(codeOf(depends)).toBe("invalid");
  await moveTask(ctx, f, { parentTaskId: e });
  await moveTask(ctx, h, { parentTaskId: g });
  const moved = await race(
    ctx,
    (ctx) => moveTask(ctx, e, { parentTaskId: h }),
    (ctx) => moveTask(ctx, g, { parentTaskId: f }),
  );
  expect(codeOf(moved)).toBe("invalid");
});

it("locks what a task has become while it waited", async () => {
  const ctx = await setup();
  const { board, a, b, c } = await boardWithTasks(ctx, 3);
  const other = await createBoard(ctx, { name: "Other" });
  // A subtask that joined.
  const subtree = await locksAfter(
    ctx,
    (ctx) => createTask(ctx, { title: "Child", parentTaskId: a.id }),
    (ctx) => lockSubtree(ctx, a.id),
    () => free(ctx, A),
  );
  expect(subtree.toSorted()).toEqual([b.id, c.id].toSorted());
  // Another board.
  const moved = await locksAfter(
    ctx,
    (ctx) => moveTask(ctx, b.id, { boardId: other.id }),
    (ctx) => lockTask(ctx, b.id),
    () => free(ctx, schema.boards),
  );
  expect(moved).toEqual([board.id]);
  // Leaving a parent it did not have before changes the structure of the board.
  const left = await locksAfter(
    ctx,
    (ctx) => moveTask(ctx, c.id, { parentTaskId: a.id }),
    (ctx) => moveTask(ctx, c.id, { parentTaskId: null }),
    () => free(ctx, schema.boards, "no key update"),
  );
  expect(left).toEqual([other.id]);
});

it("starts over instead of waiting for a second lock while it holds the first", async () => {
  const ctx = await setup();
  const { a, b } = await boardWithTasks(ctx, 2);
  let runs = 0;
  await race(
    ctx,
    (ctx) => updateTask(ctx, b.id, { title: "Held" }),
    (ctx) =>
      tx(ctx, async (ctx) => {
        runs += 1;
        await lockTask(ctx, a.id);
        await lockTask(ctx, b.id);
      }),
  );
  // The second run asks for both at once and may wait for them.
  expect(runs).toBe(2);
});

it("serializes assigning with turning the account off and leaves a valid row both ways", async () => {
  const ctx = await setup({ actor: "owner", role: "owner" });
  const ownerId = ctx.userId;
  if (!ownerId) throw new Error("owner id missing");
  const bob = await createTestCtx({ db: testDb(ctx), actor: "bob" });
  const bobId = bob.userId;
  if (!bobId) throw new Error("bob id missing");
  const board = await createBoard(ctx, { name: "Assign off" });
  const task = await createTask(ctx, { boardId: board.id, title: "Work" });

  // The account is turned off first; the assignment waits, then sees it is disabled and fails.
  const refused = await race(
    ctx,
    (c) => updateUserAdmin(testDb(c), bobId, { disabled: true }, { actorId: ownerId }),
    (c) => updateTask(c, task.id, { assigneeId: bobId }),
  );
  expect(codeOf(refused)).toBe("invalid");
  expect(await rowOf(ctx, task.id)).toMatchObject({
    assigneeId: null,
    assignedAt: null,
    assignedBy: null,
    assignmentSeenAt: null,
  });
  const [bobRow] = await ctx.server.select().from(schema.users).where(eq(schema.users.id, bobId));
  expect(bobRow?.disabledAt).not.toBeNull();

  // Assignment first; turning the account off waits and then disables it. The task keeps its assignee.
  await updateUserAdmin(testDb(ctx), bobId, { disabled: false }, { actorId: ownerId });
  const assigned = await race(
    ctx,
    (c) => updateTask(c, task.id, { assigneeId: bobId }),
    (c) => updateUserAdmin(testDb(c), bobId, { disabled: true }, { actorId: ownerId }),
  );
  expect(assigned.error).toBeUndefined();
  const row = await rowOf(ctx, task.id);
  expect(row).toMatchObject({
    assigneeId: bobId,
    assignedBy: "owner",
    assignmentSeenAt: null,
  });
  expect(row?.assignedAt).not.toBeNull();
  const [bobAfter] = await ctx.server.select().from(schema.users).where(eq(schema.users.id, bobId));
  expect(bobAfter?.disabledAt).not.toBeNull();
  const problems = await testDb(ctx).execute(sql`
    select id from tasks
    where (assignee_id is not null) <> (assigned_at is not null)
      or (assignee_id is not null and assigned_by is null)
  `);
  expect(problems.rows).toEqual([]);
});

it.each([
  ["duplicate", (ctx: Ctx, id: string) => duplicateTask(ctx, id)],
  ["repeat", (ctx: Ctx, id: string) => completeTask(ctx, id)],
])("never gives a %s to an account that is being turned off", async (_name, copy) => {
  const ctx = await setup({ actor: "owner", role: "owner" });
  const bob = await createTestCtx({ db: testDb(ctx), actor: "bob" });
  const ownerId = String(ctx.userId);
  const bobId = String(bob.userId);
  const board = await createBoard(ctx, { name: "Copies" });
  const task = await createTask(ctx, {
    boardId: board.id,
    title: "Weekly",
    dueAt: "2026-03-02",
    recurrence: "weekly",
    assigneeId: bobId,
  });
  const outcome = await race(
    ctx,
    (c) => updateUserAdmin(testDb(c), bobId, { disabled: true }, { actorId: ownerId }),
    (c) => copy(c, task.id),
  );
  expect(outcome.error).toBeUndefined();
  const rows = await ctx.ws.select({ id: A.id, assigneeId: A.assigneeId }).from(A);
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.id !== task.id)?.assigneeId).toBeNull();
});

it.each([
  ["one task with both below it", (ctx: Ctx, parent: string) => completeTask(ctx, parent)],
  [
    "both in one bulk edit",
    (ctx: Ctx, _parent: string, ids: string[]) => bulkUpdateTasks(ctx, ids, { complete: true }),
  ],
])("locks the people of repeating tasks in the order account changes do: %s", async (_name, complete) => {
  const ctx = await setup({ actor: "owner", role: "owner" });
  const people = [
    await createTestCtx({ db: testDb(ctx), actor: "bob" }),
    await createTestCtx({ db: testDb(ctx), actor: "carol" }),
  ];
  const [low, high] = people.map(({ userId }) => String(userId)).sort();
  const board = await createBoard(ctx, { name: "Lock order" });
  const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
  const ids: string[] = [];
  // The first to repeat belongs to the last account in id order.
  for (const assigneeId of [high, low]) {
    const repeating = { title: "Weekly", dueAt: "2026-03-02", recurrence: "weekly", assigneeId };
    ids.push((await createTask(ctx, { ...repeating, parentTaskId: parent.id })).id);
  }
  // As an account change does: it has the first account and then wants the second.
  let change: Ctx | undefined;
  const lockUser = (c: Ctx, id: string | undefined) =>
    testDb(c).execute(sql`select id from users where id = ${id} for no key update nowait`);
  const outcome = await race(
    ctx,
    async (c) => {
      change = c;
      await lockUser(c, low);
    },
    (c) => complete(c, parent.id, ids),
    // Not granted when the completion already holds it while waiting for the first.
    async () => {
      if (change) await lockUser(change, high);
    },
  );
  expect(outcome.error).toBeUndefined();
  const open = await ctx.ws.select({ assigneeId: A.assigneeId }).from(A).where(eq(A.status, "open"));
  expect(open.flatMap((row) => row.assigneeId ?? []).sort()).toEqual([low, high]);
});

it("lets two assignments to one person run together while turning that account off waits", async () => {
  const ctx = await setup({ actor: "owner", role: "owner" });
  const ownerId = ctx.userId;
  if (!ownerId) throw new Error("owner id missing");
  const bob = await createTestCtx({ db: testDb(ctx), actor: "bob" });
  const bobId = bob.userId;
  if (!bobId) throw new Error("bob id missing");
  const { a, b } = await boardWithTasks(ctx, 2);

  const held = await hold(ctx, (c) => updateTask(c, a.id, { assigneeId: bobId }));
  let committed = false;
  const commit = async () => {
    if (committed) return;
    committed = true;
    await held.commit();
  };
  try {
    const second = settle(updateTask(waiterOf(ctx), b.id, { assigneeId: bobId }));
    const raced = await Promise.race([
      second.then((outcome) => ({ outcome })),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1_000)),
    ]);
    expect(raced).not.toBeNull();
    expect((raced as { outcome: Outcome } | null)?.outcome.error).toBeUndefined();

    const disabling = settle(
      updateUserAdmin(testDb(waiterOf(ctx)), bobId, { disabled: true }, { actorId: ownerId }),
    );
    await untilWaiting(ctx, held.pid);
    await commit();
    expect((await disabling).error).toBeUndefined();
  } finally {
    await commit();
  }
  const rows = await ctx.ws.select({ id: A.id, assigneeId: A.assigneeId }).from(A);
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.assigneeId === bobId)).toBe(true);
});

describe("removing somebody from the workspace", () => {
  async function withBob() {
    const ctx = await setup({ actor: "owner", role: "owner" });
    const bob = await createTestCtx({ db: testDb(ctx), actor: "bob" });
    const bobId = String(bob.userId);
    const member = { workspaceId: ctx.workspace.id, userId: bobId };
    const remove = (c: Ctx) => removeWorkspaceMember(testDb(c), member, { actorId: String(ctx.userId) });
    const board = await createBoard(ctx, { name: "Work" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Weekly",
      dueAt: "2026-03-02",
      recurrence: "weekly",
    });
    return { ctx, bob, bobId, member, remove, task };
  }

  it("and giving them a task leaves a task of nobody, or one that was theirs before", async () => {
    const { ctx, bobId, member, remove, task } = await withBob();
    const give = (c: Ctx) => updateTask(c, task.id, { assigneeId: bobId });
    expect(codeOf(await race(ctx, remove, give))).toBe("invalid");
    expect((await rowOf(ctx, task.id))?.assigneeId).toBeNull();

    await addWorkspaceMember(testDb(ctx), { ...member, role: "member" }, new Date());
    expect((await race(ctx, give, remove)).error).toBeUndefined();
    expect((await getTask(ctx, task.id))?.assignee).toMatchObject({ id: bobId, disabled: true });
  });

  it("never gives them a copy, a next repeat or a task back by undo", async () => {
    const { ctx, bobId, member, remove, task } = await withBob();
    await updateTask(ctx, task.id, { assigneeId: bobId });
    const back = () => addWorkspaceMember(testDb(ctx), { ...member, role: "member" }, new Date());
    const others = async () =>
      (await ctx.ws.select().from(A)).filter((row) => row.id !== task.id).map((row) => row.assigneeId);

    expect((await race(ctx, remove, (c) => duplicateTask(c, task.id))).error).toBeUndefined();
    expect(await others()).toEqual([null]);
    await back();
    expect((await race(ctx, remove, (c) => completeTask(c, task.id))).error).toBeUndefined();
    expect(await others()).toEqual([null, null]);
    await back();
    const { batchId } = await bulkUpdateTasks(ctx, [task.id], { assigneeId: null });
    expect((await race(ctx, remove, (c) => undoBatch(c, String(batchId)))).error).toBeUndefined();
    expect((await rowOf(ctx, task.id))?.assigneeId).toBeNull();
  });

  type Setup = Awaited<ReturnType<typeof withBob>> & { keyId: string };
  const asOwner = ({ ctx }: Setup) => ({ actorId: String(ctx.userId) });
  it.each<[string, string, string, (s: Setup, c: Ctx) => Promise<unknown>]>([
    ["removed", "not_found", "unauthorized", ({ remove }, c) => remove(c)],
    [
      "gone by themselves",
      "not_found",
      "unauthorized",
      ({ bobId }, c) => leaveWorkspace(testDb(c), c.workspace.id, { actorId: bobId }),
    ],
    [
      "turned off",
      "unauthorized",
      "unauthorized",
      (s, c) => updateUserAdmin(testDb(c), s.bobId, { disabled: true }, asOwner(s)),
    ],
    [
      "in an archived workspace",
      "workspace_archived",
      "workspace_archived",
      (s, c) => setWorkspaceArchived(testDb(c), c.workspace.id, true, asOwner(s)),
    ],
    [
      "without their key",
      "",
      "unauthorized",
      ({ ctx, keyId }, c) =>
        revokeAnyApiToken(
          testDb(c),
          { actorId: String(ctx.userId), workspaceId: c.workspace.id, id: keyId },
          new Date(),
        ),
    ],
  ])("lets what somebody is just sending in, and nothing once they are %s", async (_, own, byKey, end) => {
    const base = await withBob();
    const { ctx, bob, member, task } = base;
    const { record } = await createApiToken(testDb(ctx), member, "agent", new Date());
    const agent: Ctx = { ...bob, actor: "token:agent", role: null, keyId: record.id };
    const send = (c: Ctx, body: string) => createComment(c, task.id, body);

    const held = await hold(agent, (c) => send(c, "In time"));
    const ended = settle(end({ ...base, keyId: record.id }, waiterOf(ctx)));
    await untilWaiting(ctx, held.pid);
    // Asked for after the end of the access, so they get their turn after it.
    const late = [settle(send(bob, "Late")), settle(send(agent, "Late"))];
    await held.commit();
    expect((await ended).error).toBeUndefined();
    expect((await Promise.all(late)).map((outcome) => (outcome.error ? codeOf(outcome) : ""))).toEqual([
      own,
      byKey,
    ]);
    const comments = await ctx.ws.select().from(schema.taskComments);
    expect(comments.map(({ body }) => body).sort()).toEqual(own ? ["In time"] : ["In time", "Late"]);
  });

  it("lets an undo of theirs through whole or not at all", async () => {
    const { ctx, bob, member, remove, task } = await withBob();
    const other = await createTask(ctx, { boardId: task.boardId, title: "Other" });
    const urgent = async () =>
      (await ctx.ws.select().from(A)).filter((row) => row.priority === "high").length;
    const change = () => bulkUpdateTasks(bob, [task.id, other.id], { priority: "high" });

    const first = await change();
    const asBob = createCtx({ ...bob, db: testDb(waiterOf(ctx)) });
    expect(codeOf(await race(ctx, remove, () => undoBatch(asBob, String(first.batchId))))).toBe("not_found");
    expect(await urgent()).toBe(2);

    await addWorkspaceMember(testDb(ctx), { ...member, role: "member" }, new Date());
    const held = await hold(bob, (c) => undoBatch(c, String(first.batchId)));
    const removed = settle(remove(waiterOf(ctx)));
    await untilWaiting(ctx, held.pid);
    await held.commit();
    expect((await removed).error).toBeUndefined();
    expect(await urgent()).toBe(0);
  });

  it("never makes writes of one person wait for each other", async () => {
    const { ctx, bob, task } = await withBob();
    const other = await createTask(ctx, { boardId: task.boardId, title: "Other" });
    await alongside(
      bob,
      (c) => updateTask(c, task.id, { title: "One" }),
      (c) => updateTask(c, other.id, { title: "Two" }),
    );
  });

  it("stops the server's own work when the workspace is archived", async () => {
    const { ctx } = await withBob();
    await setWorkspaceArchived(testDb(ctx), ctx.workspace.id, true, { actorId: String(ctx.userId) });
    const system = { ...ctx, actor: "system", userId: null, role: null };
    await expect(tx(system, async () => {})).rejects.toMatchObject({ code: "workspace_archived" });
  });

  it("cannot be put off by somebody who keeps writing", async () => {
    const { ctx, bob, remove, task } = await withBob();
    const outcomes: Outcome[] = [];
    let writing = true;
    const writers = Array.from({ length: 4 }, async () => {
      while (writing) {
        const outcome = await settle(createComment(bob, task.id, "Still here"));
        outcomes.push(outcome);
        if (outcome.error) return;
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const started = performance.now();
    await remove(waiterOf(ctx));
    expect(performance.now() - started).toBeLessThan(2_000);
    await Promise.race([Promise.all(writers), new Promise((resolve) => setTimeout(resolve, 3_000))]);
    writing = false;
    expect(outcomes.filter((outcome) => outcome.error).map(codeOf)).toEqual(Array(4).fill("not_found"));
  });

  it("leaves no key that works, whichever comes first", async () => {
    const { ctx, bobId, member, remove } = await withBob();
    const makeKey = (c: Ctx) => createApiToken(testDb(c), member, "agent", new Date());
    expect(codeOf(await race(ctx, remove, makeKey))).toBe("not_found");
    await addWorkspaceMember(testDb(ctx), { ...member, role: "member" }, new Date());
    let raw = "";
    const made = await race(
      ctx,
      async (c) => {
        raw = (await makeKey(c)).token;
      },
      remove,
    );
    expect(made.error).toBeUndefined();
    expect(await verifyApiToken(testDb(ctx), raw, new Date())).toBeNull();
    const keys = await testDb(ctx).select().from(schema.apiTokens).where(eq(schema.apiTokens.userId, bobId));
    expect(keys.map((key) => key.revokedAt === null)).toEqual([false]);
  });
});

it("restarts a bulk edit when a task it did not lock becomes live while it waited", async () => {
  const ctx = await setup({ actor: "owner", role: "owner" });
  const first = await createBoard(ctx, { name: "First bulk board" });
  const second = await createBoard(ctx, { name: "Second bulk board" });
  const a = await createTask(ctx, { boardId: first.id, title: "Live" });
  const b = await createTask(ctx, { boardId: second.id, title: "Trashed" });
  await deleteTask(ctx, b.id);

  const held = await hold(ctx, (c) => updateTask(c, a.id, { title: "Held" }));
  const waiter = waiterOf(ctx);
  let starts = 0;
  const countedDb = new Proxy(testDb(waiter), {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return (...args: unknown[]) => {
          starts += 1;
          return (target.transaction as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Db;
  const waiting = settle(
    bulkUpdateTasks(createCtx({ ...waiter, db: countedDb }), [a.id, b.id], { priority: "high" }),
  );
  try {
    await untilWaiting(ctx, held.pid);
    // A trashed id the edit skipped while locking becomes live before prepare reads.
    await restoreTask(waiter, b.id);
  } finally {
    await held.commit();
  }
  const outcome = await waiting;
  expect(outcome.error).toBeUndefined();
  expect(starts).toBe(2);
  expect((await getTask(ctx, a.id))?.priority).toBe("high");
  expect((await getTask(ctx, b.id))?.priority).toBe("high");
});

it("answers reads while writes queue up for a board that stays locked", async () => {
  const ctx = await setup();
  const { board, tasks, a } = await boardWithTasks(ctx, 12);
  const held = await hold(ctx, (ctx) => lockBoards(ctx, [board.id], "exclusive"));
  const edits = tasks.map((task) => updateTask(ctx, task.id, { title: "Edited" }));
  const started = performance.now();
  for (let i = 0; i < 5; i++) expect((await getTask(ctx, a.id))?.title).toBe("Task 0");
  expect(performance.now() - started).toBeLessThan(2_000);
  await held.commit();
  await Promise.all(edits);
  expect((await liveTasks(ctx)).every((task) => task.title === "Edited")).toBe(true);
});

it("waits for the board before it locks a task when it is going to need both", async () => {
  const ctx = await setup();
  const { board, a, b, c } = await boardWithTasks(ctx, 3);
  await updateTask(ctx, a.id, { dueAt: "2030-01-01", recurrence: "daily" });
  const create = (ctx: Ctx) => createTask(ctx, { boardId: board.id, title: "Being created" });
  const waitsFreeHanded = async (id: string, second: (ctx: Ctx) => Promise<unknown>) => {
    const outcome = await race(ctx, create, second, async () => expect(await free(ctx, A)).toContain(id));
    expect(outcome.error).toBeUndefined();
  };
  await waitsFreeHanded(a.id, (ctx) => completeTask(ctx, a.id));
  await waitsFreeHanded(b.id, (ctx) => duplicateTask(ctx, b.id));
  await waitsFreeHanded(b.id, (ctx) => createTask(ctx, { title: "Child", parentTaskId: b.id }));

  // The same when the task only starts to repeat while the completion waits for it.
  const complete = [
    [b.id, (ctx: Ctx) => completeTask(ctx, b.id)],
    [c.id, (ctx: Ctx) => bulkUpdateTasks(ctx, [c.id], { complete: true })],
  ] as const;
  for (const [id, second] of complete) {
    const repeating = await hold(ctx, (ctx) =>
      updateTask(ctx, id, { dueAt: "2030-01-01", recurrence: "daily" }),
    );
    const outcome = settle(second(waiterOf(ctx)));
    await untilWaiting(ctx, repeating.pid);
    const creating = await hold(ctx, create);
    await repeating.commit();
    await untilWaiting(ctx, creating.pid);
    const unlocked = await free(ctx, A);
    await creating.commit();
    expect(unlocked).toContain(id);
    expect((await outcome).error).toBeUndefined();
    expect((await rowOf(ctx, id))?.nextTaskId).not.toBeNull();
  }
});

it("takes the strongest board lock at once when a board is starred and gets a new key", async () => {
  const ctx = await setup();
  const { board, a } = await boardWithTasks(ctx, 1);
  const outcome = await race(
    ctx,
    (ctx) => updateTask(ctx, a.id, { title: "Being edited" }),
    (ctx) => updateBoard(ctx, board.id, { starred: true, key: "NEWKY" }),
    async () => expect(await free(ctx, schema.boards, "no key update")).toEqual([board.id]),
  );
  expect(outcome.value).toMatchObject({ starred: true, key: "NEWKY" });
});

it("completes a subtask once when its parent is completed at the same time", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const child = await createTask(ctx, { title: "Child", parentTaskId: a.id });
  const outcome = await race(
    ctx,
    (ctx) => completeTask(ctx, child.id),
    (ctx) => completeTask(ctx, a.id),
  );
  expect(outcome.value).toMatchObject({ completedIds: [a.id] });
});

it("creates one next occurrence when a recurring task is completed twice at once", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  await updateTask(ctx, a.id, { dueAt: "2030-01-01", recurrence: "daily" });
  const complete = (ctx: Ctx) => completeTask(ctx, a.id);
  expect((await race(ctx, complete, complete)).value).toMatchObject({ completedIds: [], spawned: null });
  expect(await liveTasks(ctx)).toHaveLength(2);
});

it("does not undo over a newer change, and undoes a batch once", async () => {
  const ctx = await setup();
  const { a, b } = await boardWithTasks(ctx, 2);
  const { batchId } = await bulkUpdateTasks(ctx, [a.id, b.id], { priority: "high" });
  const undo = (ctx: Ctx) => undoBatch(ctx, batchId ?? "");
  const outcome = await race(ctx, (ctx) => updateTask(ctx, a.id, { priority: "low" }), undo);
  expect(outcome.value).toMatchObject({ status: "partially_undone", skipped: ["priority"] });
  expect((await rowOf(ctx, a.id))?.priority).toBe("low");
  expect((await rowOf(ctx, b.id))?.priority).toBe("none");

  const second = await bulkUpdateTasks(ctx, [a.id], { priority: "normal" });
  const undoSecond = (ctx: Ctx) => undoBatch(ctx, second.batchId ?? "");
  expect((await race(ctx, undoSecond, undoSecond)).value).toMatchObject({ status: "already_undone" });
});

it("remembers for undo what a bulk edit really replaced", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const outcome = await race(
    ctx,
    (ctx) => updateTask(ctx, a.id, { priority: "high" }),
    (ctx) => bulkUpdateTasks(ctx, [a.id], { priority: "low" }),
  );
  await undoBatch(ctx, (outcome.value as { batchId: string }).batchId);
  expect((await rowOf(ctx, a.id))?.priority).toBe("high");
});

it("undoes a batch once, also when its tasks are gone for good", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const { batchId } = await bulkUpdateTasks(ctx, [a.id], { priority: "high" });
  await deleteTask(ctx, a.id);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(await purgeTrash(ctx, 0)).toBe(1);
  const undo = (ctx: Ctx) => undoBatch(ctx, batchId ?? "");
  expect((await race(ctx, undo, undo)).value).toMatchObject({ status: "already_undone" });
});

it("does not close a circle by undoing a removed dependency", async () => {
  const ctx = await setup();
  const { tasks } = await boardWithTasks(ctx, 4);
  const [a, b, c, d] = tasks.map((task) => task.id) as [string, string, string, string];
  await updateTask(ctx, a, { dependsOn: [b] });
  const { batchId } = await bulkUpdateTasks(ctx, [a], { dependsOn: [] });
  await updateTask(ctx, b, { dependsOn: [c] });
  await updateTask(ctx, d, { dependsOn: [a] });
  const outcome = await race(
    ctx,
    (ctx) => updateTask(ctx, c, { dependsOn: [d] }),
    (ctx) => undoBatch(ctx, batchId ?? ""),
  );
  expect(outcome.value).toMatchObject({ status: "partially_undone", skipped: ["dependsOn"] });
});

it("gives a task back only a number it had on that board", async () => {
  const ctx = await setup();
  const web = await createBoard(ctx, { name: "Web" });
  const ops = await createBoard(ctx, { name: "Ops" });
  const other = await createBoard(ctx, { name: "Other" });
  const x = await createTask(ctx, { boardId: web.id, title: "x" });
  await createTask(ctx, { boardId: ops.id, title: "first" });
  await createTask(ctx, { boardId: ops.id, title: "second" });
  const y = await createTask(ctx, { boardId: ops.id, title: "y" });
  const { batchId } = await bulkUpdateTasks(ctx, [x.id, y.id], { boardId: other.id });
  await moveTask(ctx, y.id, { parentTaskId: x.id });
  await undoBatch(ctx, batchId ?? "");
  expect((await getTask(ctx, x.id))?.identifier).toBe("WEB-1");
  // OPS-3 follows its new parent to a board that has not come to number 3 yet.
  expect((await getTask(ctx, y.id))?.identifier).toBe("WEB-2");
  expect((await createTask(ctx, { boardId: web.id, title: "next" })).identifier).toBe("WEB-3");
});

it("does not undo a completion whose next occurrence somebody just edited", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  await updateTask(ctx, a.id, { dueAt: "2030-01-01", recurrence: "daily" });
  const { spawned } = await completeTask(ctx, a.id);
  const outcome = await race(
    ctx,
    (ctx) => createComment(ctx, spawned?.id ?? "", "Already started"),
    (ctx) => reopenTask(ctx, a.id, undefined, { undoCompletion: true }),
  );
  expect(codeOf(outcome)).toBe("conflict");
  expect((await rowOf(ctx, spawned?.id ?? ""))?.deletedAt).toBeNull();
});

it("lets nobody edit a next occurrence that is just taken back, and takes it back once", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  await updateTask(ctx, a.id, { dueAt: "2030-01-01", recurrence: "daily" });
  const { spawned } = await completeTask(ctx, a.id);
  const id = spawned?.id ?? "";
  const undo = (ctx: Ctx) => reopenTask(ctx, a.id, undefined, { undoCompletion: true });
  const held = await hold(ctx, undo);
  const waiter = waiterOf(ctx);
  const others = [
    settle(updateTask(waiter, id, { title: "Mine" })),
    settle(createTask(waiter, { title: "Below", parentTaskId: id })),
    settle(undo(waiter)),
  ];
  await untilWaiting(ctx, held.pid);
  await held.commit();
  const [edit, child, second] = await Promise.all(others);
  expect([edit, child].map((outcome) => outcome && codeOf(outcome))).toEqual(["not_found", "not_found"]);
  expect(second?.value).toEqual([]);
  expect(await rowOf(ctx, id)).toBeUndefined();
  expect((await liveTasks(ctx)).map((task) => [task.id, task.status])).toEqual([[a.id, "open"]]);
});

it("sees a mention of the next occurrence that is written at the same time", async () => {
  const ctx = await setup();
  const { a, b } = await boardWithTasks(ctx, 2);
  await updateTask(ctx, a.id, { dueAt: "2030-01-01", recurrence: "daily" });
  const { spawned } = await completeTask(ctx, a.id);
  // A mention locks only the task it is written in.
  const held = await hold(ctx, (ctx) => updateTask(ctx, b.id, { notes: `After @${spawned?.identifier}` }));
  const undone = settle(reopenTask(waiterOf(ctx), a.id, undefined, { undoCompletion: true }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await held.commit();
  expect(codeOf(await undone)).toBe("conflict");
  expect(await rowOf(ctx, spawned?.id ?? "")).toBeDefined();
  expect((await rowOf(ctx, a.id))?.status).toBe("done");
});

it("creates one item for two requests with the same Idempotency-Key", async () => {
  const ctx = await setup();
  const { board } = await boardWithTasks(ctx, 0);
  const createOne = (ctx: Ctx) =>
    withIdempotency(
      ctx,
      { key: "task-1", kind: "task", request: {} },
      (ctx) => createTask(ctx, { boardId: board.id, title: "Once" }),
      getTask,
    );
  const outcome = await race(ctx, createOne, createOne);
  const [only, ...rest] = await liveTasks(ctx);
  expect(rest).toEqual([]);
  expect(outcome.value).toMatchObject({ id: only?.id });

  // The key of a board is taken by the first request, which must not make the second one fail.
  const createKeyed = (ctx: Ctx) =>
    withIdempotency(
      ctx,
      { key: "board-1", kind: "board", request: {} },
      (ctx) => createBoard(ctx, { name: "Keyed", key: "KEYED" }),
      async (ctx, id) => ({ id: (await listBoards(ctx)).find((item) => item.id === id)?.id ?? "" }),
    );
  expect((await race(ctx, createKeyed, createKeyed)).error).toBeUndefined();
  expect((await listBoards(ctx)).filter((item) => item.name === "Keyed")).toHaveLength(1);
});

it("keeps a task off a stage, label or board that goes away", async () => {
  const ctx = await setup();
  const { board, todo, doing, a, b } = await boardWithTasks(ctx, 2);
  const move = (ctx: Ctx) => moveTask(ctx, a.id, { stageId: doing.id });
  await race(ctx, move, (ctx) => deleteStage(ctx, doing.id, { moveTo: todo.id }));
  expect((await rowOf(ctx, a.id))?.stageId).toBe(todo.id);
  const review = await createStage(ctx, board.id, { name: "Review" });
  const late = await race(
    ctx,
    (ctx) => deleteStage(ctx, review.id),
    (ctx) => moveTask(ctx, a.id, { stageId: review.id }),
  );
  expect(codeOf(late)).toBe("invalid");

  const label = await createLabel(ctx, board.id, { name: "Bug" });
  const labelled = await race(
    ctx,
    (ctx) => deleteLabel(ctx, label.id),
    (ctx) => bulkUpdateTasks(ctx, [a.id], { addLabelIds: [label.id] }),
  );
  expect(codeOf(labelled)).toBe("not_found");

  const other = await createBoard(ctx, { name: "Other" });
  const archived = await race(
    ctx,
    (ctx) => archiveBoard(ctx, other.id),
    (ctx) => moveTask(ctx, b.id, { boardId: other.id }),
  );
  expect(codeOf(archived)).toBe("invalid");
  await archiveBoard(ctx, other.id, false);
  // An edit under way finishes first; the archive waits for it.
  await moveTask(ctx, b.id, { boardId: other.id });
  await race(
    ctx,
    (ctx) => updateTask(ctx, b.id, { title: "Before" }),
    (ctx) => archiveBoard(ctx, other.id),
  );
  expect((await rowOf(ctx, b.id))?.title).toBe("Before");
  await archiveBoard(ctx, other.id, false);
  const gone = await race(
    ctx,
    (ctx) => deleteBoard(ctx, other.id),
    (ctx) => updateTask(ctx, b.id, { title: "After" }),
  );
  expect(codeOf(gone)).toBe("not_found");
});

it("follows a task that moves to another board while an edit waits for it", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const other = await createBoard(ctx, { name: "Other" });
  const outcome = await race(
    ctx,
    (ctx) => moveTask(ctx, a.id, { boardId: other.id }),
    (ctx) => updateTask(ctx, a.id, { title: "Found it" }),
  );
  expect(outcome.error).toBeUndefined();
  expect(await rowOf(ctx, a.id)).toMatchObject({ boardId: other.id, title: "Found it" });
});

it("puts a comment on a board that is being deleted into the trash too", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  const other = await createBoard(ctx, { name: "Other" });
  await moveTask(ctx, a.id, { boardId: other.id });
  const deleted = await race(
    ctx,
    (ctx) => createComment(ctx, a.id, "Last words"),
    (ctx) => deleteBoard(ctx, other.id),
    async () => expect(await free(ctx, schema.boards, "no key update")).toContain(other.id),
  );
  expect(deleted.value).toBe(true);
  const [comment] = await ctx.ws.select().from(schema.taskComments);
  expect(comment?.deleteBatchId).toBe(`board:${other.id}`);
});

it("restores a task to where its parent is now, or not at all", async () => {
  const ctx = await setup();
  const { a, b, c } = await boardWithTasks(ctx, 3);
  const other = await createBoard(ctx, { name: "Other" });
  const trashedChild = async (parentTaskId: string) => {
    const child = await createTask(ctx, { title: "Child", parentTaskId });
    await deleteTask(ctx, child.id);
    return child.id;
  };
  const late = await trashedChild(a.id);
  const refused = await race(
    ctx,
    (ctx) => deleteTask(ctx, a.id),
    (ctx) => restoreTask(ctx, late),
  );
  expect(codeOf(refused)).toBe("conflict");

  const early = await trashedChild(b.id);
  await race(
    ctx,
    (ctx) => restoreTask(ctx, early),
    (ctx) => deleteTask(ctx, b.id),
  );
  expect((await rowOf(ctx, early))?.deleteBatchId).toBe(`task:${b.id}`);

  const moving = await trashedChild(c.id);
  const boards = await locksAfter(
    ctx,
    (ctx) => moveTask(ctx, c.id, { boardId: other.id }),
    (ctx) => restoreTask(ctx, moving),
    () => free(ctx, schema.boards, "no key update"),
  );
  expect(boards).not.toContain(other.id);
  expect(await rowOf(ctx, moving)).toMatchObject({ boardId: other.id, deletedAt: null });
});

it("purges only what is still old trash, with its board locked", async () => {
  let now = new Date("2030-01-01T00:00:00.000Z");
  const ctx = await setup({ now: () => now });
  const { board, a, b } = await boardWithTasks(ctx, 2);
  const other = await createBoard(ctx, { name: "Other" });
  await deleteTask(ctx, a.id);
  const purgeAt = new Date("2030-01-02T00:00:00.000Z");
  await race(
    ctx,
    async (ctx) => {
      await restoreTask(ctx, a.id);
      now = new Date("2030-01-03T00:00:00.000Z");
      await deleteTask(ctx, a.id);
    },
    (ctx) => purgeTrash({ ...ctx, now: () => purgeAt }, 0),
  );
  expect(await rowOf(ctx, a.id)).toMatchObject({ deletedAt: now.toISOString() });
  await restoreTask(ctx, a.id);

  const child = await createTask(ctx, { title: "Child", parentTaskId: b.id });
  await deleteTask(ctx, child.id);
  now = new Date("2030-01-04T00:00:00.000Z");
  const boards = await locksAfter(
    ctx,
    (ctx) => moveTask(ctx, b.id, { boardId: other.id }),
    (ctx) => purgeTrash(ctx, 0),
    () => free(ctx, schema.boards, "key share"),
  );
  expect(boards).toEqual([board.id]);
  expect(await rowOf(ctx, child.id)).toBeUndefined();
});

it("announces the board that stops being the default when two are chosen at once", async () => {
  const changed: string[] = [];
  const ctx = await setup({ onChange: (event) => changed.push(event.id) });
  await createBoard(ctx, { name: "Old" });
  const first = await createBoard(ctx, { name: "First" });
  const second = await createBoard(ctx, { name: "Second" });
  changed.length = 0;
  await race(
    ctx,
    (ctx) => setDefaultBoard(ctx, first.id),
    (ctx) => setDefaultBoard(ctx, second.id),
  );
  expect(changed).toEqual([first.id, second.id]);
  expect((await listBoards(ctx)).filter((item) => item.isDefault).map((item) => item.id)).toEqual([
    second.id,
  ]);
});

it("orders tasks that share a position and makes room between them again", async () => {
  const ctx = await setup();
  const { todo, tasks, a, b } = await boardWithTasks(ctx, 6);
  const at = async (id: string) => (await rowOf(ctx, id))?.position ?? 0;
  const order = async () =>
    (await liveTasks(ctx).orderBy(A.position, A.createdAt, A.id)).map((row) => row.id);
  // Two moves into the same gap that do not see each other pick the same position.
  const [, , , d, e, f] = tasks as [Task, Task, Task, Task, Task, Task];
  await alongside(
    ctx,
    (ctx) => moveTask(ctx, e.id, { afterId: a.id }),
    (ctx) => moveTask(ctx, d.id, { afterId: a.id }),
  );
  expect(await at(d.id)).toBe(await at(e.id));
  expect((await order()).slice(0, 4)).toEqual([a.id, d.id, e.id, b.id]);
  // Two moves between the equal ones both need new numbers for the whole column.
  const [first, second] = await Promise.all([
    settle(moveTask(ctx, f.id, { afterId: d.id })),
    settle(moveTask(ctx, b.id, { beforeId: e.id })),
  ]);
  expect([first.error, second.error]).toEqual([undefined, undefined]);
  const ids = await order();
  expect([ids[0], ids[1], ids[4]]).toEqual([a.id, d.id, e.id]);
  expect(new Set(ids.slice(2, 4))).toEqual(new Set([b.id, f.id]));
  // Two complete orders at once: one of them wins, not a mixture.
  const forward = tasks.map((task) => task.id);
  const backward = [...forward].reverse();
  await race(
    ctx,
    (ctx) => reorderTasks(ctx, forward, { stageId: todo.id }),
    (ctx) => reorderTasks(ctx, backward, { stageId: todo.id }),
  );
  expect(await order()).toEqual(backward);
});

it("does not renumber a task that is just leaving the column", async () => {
  const ctx = await setup();
  const { doing, a, b, c, tasks } = await boardWithTasks(ctx, 4);
  const last = tasks[3]?.id ?? "";
  await updateTask(ctx, b.id, { position: a.position + 1 });
  await race(
    ctx,
    (ctx) => moveTask(ctx, last, { stageId: doing.id }),
    (ctx) => moveTask(ctx, c.id, { afterId: a.id }),
  );
  expect(await rowOf(ctx, last)).toMatchObject({ stageId: doing.id, position: 1000 });
});

it("does not remind about a task that was just moved to another day or completed", async () => {
  const ctx = await setup({ now: () => new Date("2029-01-01T00:00:00.000Z") });
  const { a, b, c } = await boardWithTasks(ctx, 3);
  for (const task of [a, b, c]) {
    await updateTask(ctx, task.id, { dueAt: "2030-01-01T10:00:00.000Z", remindOffset: 0 });
  }
  const fire = (ctx: Ctx) => fireDueReminders(ctx, new Date("2030-01-01T10:00:30.000Z"));
  const outcome = await race(
    ctx,
    async (ctx) => {
      await updateTask(ctx, a.id, { dueAt: "2030-02-01T10:00:00.000Z" });
      await completeTask(ctx, b.id);
    },
    fire,
  );
  expect((outcome.value as Array<{ task: Task }>).map((item) => item.task.id)).toEqual([c.id]);
  expect(await fire(ctx)).toEqual([]);
});

it("makes one default board and one owner of a key when two people start at once", async () => {
  const ctx = await setup();
  await race(ctx, ensureDefaultBoard, (ctx) => createTask(ctx, { title: "First" }));
  expect(await listBoards(ctx)).toHaveLength(1);
  const board = (ctx: Ctx) => createBoard(ctx, { name: "Garden", key: "GARDN" });
  expect(codeOf(await race(ctx, board, board))).toBe("conflict");
});

it("runs again after a deadlock and announces each change once", async () => {
  const events: string[] = [];
  const ctx = await setup({ onChange: (event) => events.push(`${event.action} ${event.id}`) });
  const { a, b } = await boardWithTasks(ctx, 2);
  events.length = 0;
  let runs = 0;
  let bothStarted = () => {};
  const started = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  const crossing = (firstId: string, secondId: string, title: string) =>
    tx(ctx, async (ctx) => {
      emitChange(ctx, { entity: "task", id: title, boardId: null, action: "ran" });
      const rename = (id: string) => ctx.ws.update(A).set({ title }).where(eq(A.id, id));
      await rename(firstId);
      if (++runs === 2) bothStarted();
      await started;
      await rename(secondId);
    });
  await Promise.all([crossing(a.id, b.id, "one"), crossing(b.id, a.id, "two")]);
  expect(runs).toBe(3);
  expect((await rowOf(ctx, a.id))?.title).toBe((await rowOf(ctx, b.id))?.title);
  expect(events.toSorted()).toEqual(["ran one", "ran two"]);
});

it("reads one moment in time", async () => {
  const ctx = await setup();
  const { a } = await boardWithTasks(ctx, 1);
  let change = () => {};
  const changed = new Promise<void>((resolve) => {
    change = resolve;
  });
  const reading = snapshot(ctx, async (snap) => {
    const before = await getTask(snap, a.id);
    change();
    await updated;
    expect(await getTask(snap, a.id)).toEqual(before);
    await expect(updateTask(snap, a.id, { title: "No" })).rejects.toThrow("read-only snapshot");
    // The outer ctx would need a second connection.
    await expect(getTask(ctx, a.id)).rejects.toThrow("outside the active transaction");
  });
  const updated = changed.then(() => updateTask(ctx, a.id, { title: "Changed" }));
  await reading;
  expect((await getTask(ctx, a.id))?.title).toBe("Changed");
});

it("holds together when eight people change two boards at random", async () => {
  const ctx = await setup();
  const boards = [];
  for (const name of ["Alpha", "Beta"]) boards.push(await createBoard(ctx, { name }));
  const boardIds = boards.map((board) => board.id);
  for (let i = 0; i < 30; i++) {
    await createTask(ctx, {
      boardId: boardIds[i % 2],
      title: `start ${i}`,
      ...(i % 5 === 0 ? { dueAt: "2030-01-01", recurrence: "daily" } : {}),
    });
  }
  const label = await createLabel(ctx, boardIds[0] ?? "", { name: "Bug" });
  const unexpected: unknown[] = [];
  /** What the activity log must hold exactly once. */
  const written: { action: string; taskId: string; text: string }[] = [];
  let succeeded = 0;

  const work = async (worker: number) => {
    let seed = worker * 7919 + 17;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let step = 0; step < 60; step++) {
      const text = `w${worker} s${step}`;
      const rows = await ctx.ws.select().from(A);
      const live = rows.filter((row) => !row.deletedAt);
      const pick = <T>(items: T[]): T => {
        const item = items[random(items.length)];
        if (item === undefined) throw new ServiceError("not_found", "nothing to pick");
        return item;
      };
      const boardId = pick(boardIds);
      const stages = async (id: string) => (await listStages(ctx, id)).map((stage) => stage.id);
      const some = () => [...new Set([pick(live).id, pick(live).id, pick(live).id])];
      const undo = async (batchId: string | null) => {
        if (batchId && random(2)) await undoBatch(ctx, batchId);
      };
      const create = async (input: Parameters<typeof createTask>[1]) => {
        const { id } = await createTask(ctx, { ...input, title: text });
        written.push({ action: "task.created", taskId: id, text });
      };
      const actions: (() => Promise<unknown>)[] = [
        () => create({ boardId }),
        () => create({ parentTaskId: pick(live).id }),
        () => create({ boardId, dependsOn: [pick(live).id] }),
        ...Array.from({ length: 4 }, () => async () => {
          const { id } = await updateTask(ctx, pick(live).id, { title: text, priority: "high" });
          written.push({ action: "task.updated", taskId: id, text });
        }),
        async () => {
          const { taskId } = await createComment(ctx, pick(live).id, text);
          written.push({ action: "task_comment.created", taskId, text });
        },
        () => completeTask(ctx, pick(live).id),
        () => reopenTask(ctx, pick(rows).id, undefined, { undoCompletion: random(2) === 0 }),
        () => updateTask(ctx, pick(live).id, { dueAt: "2030-03-01", recurrence: "weekly" }),
        async () => {
          const task = pick(live);
          await moveTask(ctx, task.id, { stageId: pick(await stages(task.boardId)) });
        },
        () => moveTask(ctx, pick(live).id, { afterId: pick(live).id }),
        () => moveTask(ctx, pick(live).id, { parentTaskId: pick(live).id }),
        () => moveTask(ctx, pick(live).id, { parentTaskId: null }),
        () => moveTask(ctx, pick(live).id, { boardId }),
        () => updateTask(ctx, pick(live).id, { addDependsOn: [pick(live).id] }),
        () => updateTask(ctx, pick(live).id, { dependsOn: some() }),
        () => deleteTask(ctx, pick(live).id),
        () => restoreTask(ctx, pick(rows.filter((row) => row.deletedAt)).id),
        () => restoreTask(ctx, pick(rows.filter((row) => row.deletedAt)).id),
        () => duplicateTask(ctx, pick(live).id),
        async () => undo((await bulkUpdateTasks(ctx, some(), { complete: true })).batchId),
        async () => undo((await bulkUpdateTasks(ctx, some(), { delete: true })).batchId),
        async () => undo((await bulkUpdateTasks(ctx, some(), { boardId })).batchId),
        async () => undo((await bulkUpdateTasks(ctx, some(), { dueAt: "2030-02-01" })).batchId),
        async () => undo((await bulkUpdateTasks(ctx, some(), { addLabelIds: [label.id] })).batchId),
        async () => {
          const stage = await createStage(ctx, boardId, { name: text });
          await moveTask(ctx, pick(live.filter((row) => row.boardId === boardId)).id, { stageId: stage.id });
        },
        async () => undo((await deleteStage(ctx, pick(await stages(boardId)))).batchId),
        async () => {
          await archiveBoard(ctx, boardIds[1] ?? "");
          await archiveBoard(ctx, boardIds[1] ?? "", false);
        },
        () => updateBoard(ctx, boardId, { description: text, starred: random(2) === 0 }),
        () => fireDueReminders(ctx, new Date()),
        () => purgeTrash(ctx, random(10) ? 30 : 0),
      ];
      try {
        await pick(actions)();
        succeeded += 1;
      } catch (err) {
        if (err instanceof ServiceError && ["invalid", "not_found", "conflict"].includes(err.code)) continue;
        unexpected.push(err);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, (_, worker) => work(worker)));

  expect(unexpected).toEqual([]);
  expect(succeeded).toBeGreaterThan(200);
  const problems = async (what: string, query: ReturnType<typeof sql>) => {
    const { rows } = await testDb(ctx).execute(query);
    return rows.map((row) => `${what}: ${JSON.stringify(row)}`);
  };
  const circles = (edges: ReturnType<typeof sql>) => sql`
    with recursive edges(a, b) as (${edges}),
      path(start, at) as (select a, b from edges union select path.start, edges.b from path join edges on edges.a = path.at)
    select start from path where start = at`;
  expect([
    ...(await problems("parent circle", circles(sql`select id, parent_task_id from tasks`))),
    ...(await problems(
      "dependency circle",
      circles(sql`
        select d.task_id, d.depends_on_id from task_dependencies d
        join tasks s on s.id = d.task_id and s.deleted_at is null
        join tasks t on t.id = d.depends_on_id and t.deleted_at is null`),
    )),
    ...(await problems(
      "dependency across boards",
      sql`select s.id from task_dependencies d join tasks s on s.id = d.task_id
        join tasks t on t.id = d.depends_on_id where s.board_id <> t.board_id`,
    )),
    ...(await problems(
      "subtask apart from its parent",
      sql`select t.id from tasks t join tasks p on p.id = t.parent_task_id
        where t.board_id <> p.board_id or (t.deleted_at is null and p.deleted_at is not null)`,
    )),
    ...(await problems(
      "wrong stage",
      sql`select t.id, t.stage_id from tasks t left join board_stages s on s.id = t.stage_id
        where t.deleted_at is null and case when t.parent_task_id is null
          then s.id is null or s.deleted_at is not null or s.board_id <> t.board_id
          else t.stage_id is not null end`,
    )),
    ...(await problems(
      "number not handed out",
      sql`select t.id from tasks t join boards b on b.id = t.board_id where t.number >= b.next_task_number`,
    )),
    ...(await problems(
      "label of another board",
      sql`select t.id from task_labels tl join tasks t on t.id = tl.task_id
        join labels l on l.id = tl.label_id where l.board_id <> t.board_id`,
    )),
    ...(await problems(
      "occurrence of two tasks",
      sql`select next_task_id from tasks where next_task_id is not null group by 1 having count(*) > 1`,
    )),
  ]).toEqual([]);

  type Details = {
    title?: string;
    body?: string;
    changes?: { title?: { from: string; to: string }; status?: { to: string } };
  };
  const log = (await ctx.ws.select().from(schema.taskActivity).orderBy(schema.taskActivity.seq)).map(
    (row) => ({ ...row, details: (row.details ?? {}) as Details }),
  );
  const kept = (await ctx.ws.select({ id: A.id }).from(A)).map((row) => row.id);
  // A purge takes the log of its tasks along.
  for (const { action, taskId, text } of written.filter((item) => kept.includes(item.taskId))) {
    const entries = log.filter(
      ({ details, ...row }) =>
        row.action === action &&
        row.taskId === taskId &&
        [details.title, details.body, details.changes?.title?.to].includes(text),
    );
    expect(entries, `${action} "${text}"`).toHaveLength(1);
  }
  for (const id of kept) {
    const own = log.filter((row) => row.taskId === id);
    // Every title edit starts from the title another one left, so none was lost.
    const titles = own.flatMap((row) => row.details.changes?.title ?? []);
    expect(new Set(titles.map((title) => title.from)).size, `edits of ${id}`).toBe(titles.length);
    // Nobody completes a task that is done already, or reopens an open one.
    const statuses = own.flatMap((row) => {
      if (row.action === "task.completed") return ["done"];
      if (row.action === "task.reopened") return ["open"];
      return row.details.changes?.status?.to ?? [];
    });
    expect(
      statuses.filter((status, i) => status === statuses[i - 1]),
      `completions of ${id}`,
    ).toEqual([]);
  }
}, 120_000);
