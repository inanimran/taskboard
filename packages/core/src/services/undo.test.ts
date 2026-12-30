import * as schema from "@taskboard/database/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { type ChangeEvent, type Ctx, tx } from "../ctx";
import { createTestCtx, testDb } from "../testing";
import {
  type BulkPatch,
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  deleteTask,
  getTask,
  listActivity,
  moveTask,
  reopenTask,
  restoreTask,
  setTaskLabels,
  type TaskPatch,
  undoBatch,
  updateProperty,
  updateTask,
  updateTaskInTx,
} from "./index";

/** Questions of an undo that go out for 500 tasks at a time. */
const CHUNKED_QUESTIONS = 14;

/** The same numbers on every run, so that a failure can be looked at again. */
function numbers(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  return { pick, maybe: (chance: number) => next() < chance };
}

/** Two boards with tasks that have a bit of everything: subtasks, labels, values, dates, questions. */
async function world() {
  let now = new Date("2026-06-01T08:00:00.000Z");
  const events: ChangeEvent[] = [];
  const onChange = (event: ChangeEvent) => events.push(event);
  const ctx = await createTestCtx({ actor: "owner", role: "owner", now: () => now, onChange });
  const [one, two] = [await createBoard(ctx, { name: "One" }), await createBoard(ctx, { name: "Two" })];
  const labels: string[] = [];
  for (const name of ["Bug", "Idea"]) labels.push((await createLabel(ctx, one.id, { name })).id);
  const size = await createProperty(ctx, one.id, { name: "Size", type: "text" });
  const { pick, maybe } = numbers(7);
  const tasks: string[] = [];
  for (let index = 0; index < 14; index++) {
    const parentTaskId = index % 4 === 3 ? tasks[index - 1] : undefined;
    const due = maybe(0.6);
    const task = await createTask(ctx, {
      title: `Task ${index}`,
      boardId: one.id,
      ...(parentTaskId ? { parentTaskId } : { stageId: pick(one.stages).id }),
      priority: pick(["none", "low", "high"]),
      assigneeId: maybe(0.5) ? ctx.userId : null,
      dueAt: due ? pick(["2026-06-20", "2026-05-20T10:00:00.000Z"]) : null,
      remindOffset: due && maybe(0.5) ? 60 : null,
      recurrence: due && maybe(0.3) ? "weekly" : null,
      labelIds: labels.filter(() => maybe(0.5)),
      properties: maybe(0.5) ? { [size.id]: `v${index}` } : {},
      dependsOn: index > 5 && maybe(0.5) ? [tasks[0] as string] : [],
    });
    tasks.push(task.id);
  }
  const agent = { ...ctx, actor: "token:agent", role: null };
  await createComment(agent, tasks[1] as string, "Which one?", { needsAnswer: true });
  const later = () => {
    now = new Date(now.getTime() + 60_000);
  };
  return { ctx, one, two, labels, tasks, later, events };
}

/** What undo has to bring back; when a task was changed or given to somebody may differ. */
async function contents(ctx: Ctx) {
  const tasks = await ctx.ws.select().from(schema.tasks).orderBy(sql`${schema.tasks.id} collate "C"`);
  const rest = await Promise.all([
    ctx.ws.select().from(schema.taskLabels),
    ctx.ws.select().from(schema.taskPropertyValues),
    ctx.ws
      .select({ taskId: schema.taskDependencies.taskId, on: schema.taskDependencies.dependsOnId })
      .from(schema.taskDependencies),
    ctx.ws
      .select({ id: schema.taskComments.id, answeredAt: schema.taskComments.answeredAt })
      .from(schema.taskComments),
  ]);
  // Taking back a next repeat leaves it in the trash, with its labels and values.
  const trashed = tasks.filter((task) => task.deletedAt).map((task) => task.id);
  return {
    tasks: tasks
      .filter((task) => !task.deletedAt)
      .map(({ updatedAt: _, assignedAt: __, assignmentSeenAt: ___, reminderSeenAt: ____, ...task }) => task),
    rest: rest.map((rows) =>
      rows
        .map((row) => JSON.stringify(row))
        .filter((row) => !trashed.some((id) => row.includes(id)))
        .sort(),
    ),
  };
}

/** When each live task was last changed. */
const changedAt = async (ctx: Ctx) =>
  new Map((await ctx.ws.select().from(schema.tasks)).map(({ id, updatedAt }) => [id, updatedAt]));

/** The tasks that differ between two states, by themselves or in what belongs to them. */
function changedIds(a: Awaited<ReturnType<typeof contents>>, b: typeof a): string[] {
  const describe = ({ tasks, rest }: typeof a) =>
    new Map(
      tasks.map((task) => [
        task.id,
        JSON.stringify([
          task,
          ...rest.slice(0, 3).map((rows) => rows.filter((row) => row.includes(`"taskId":"${task.id}"`))),
        ]),
      ]),
    );
  const [before, after] = [describe(a), describe(b)];
  return [...after.keys()].filter((id) => before.get(id) !== after.get(id));
}

it("puts back everything a bulk edit changed, whatever it was", async () => {
  const { ctx, one, two, labels, tasks, later, events } = await world();
  const other = one.stages[2]?.id;
  const patches: BulkPatch[] = [
    { priority: "normal", assigneeId: null, dueAt: "2026-07-01" },
    { stageId: other, addLabelIds: labels.slice(0, 1), removeLabelIds: labels.slice(1) },
    { dueAt: null, priority: "high" },
    { addLabelIds: labels },
    { boardId: two.id },
    { boardId: two.id, priority: "low", dueAt: "2026-07-01T09:00:00.000Z" },
    { complete: true },
    { dependsOn: [] },
    { addDependsOn: [tasks[4] as string] },
    // Last, because deleting a task closes its questions for good.
    { delete: true },
  ];
  const top = (await contents(ctx)).tasks.filter((task) => !task.parentTaskId).map((task) => task.id);
  for (const patch of patches) {
    const before = await contents(ctx);
    const name = JSON.stringify(patch);
    const ids = patch.addDependsOn ? tasks.slice(8, 11) : patch.boardId || patch.stageId ? top : tasks;
    const { batchId } = await bulkUpdateTasks(ctx, ids, patch);
    later();
    const edited = await contents(ctx);
    expect(edited, name).not.toEqual(before);
    const timesBefore = await changedAt(ctx);
    events.length = 0;
    expect(await undoBatch(ctx, String(batchId)), name).toMatchObject({ status: "undone", skipped: [] });
    const after = await contents(ctx);

    // Everybody hears of each task that changed, and only those count as changed now.
    const undone = changedIds(edited, after);
    expect(undone.length, name).toBeGreaterThan(1);
    const heard = events.filter((event) => event.entity === "task");
    const action = patch.delete ? "restored" : "updated";
    const boardOf = new Map(after.tasks.map((task) => [task.id, task.boardId]));
    for (const id of undone) {
      expect(heard, `${name} ${id}`).toContainEqual(
        expect.objectContaining({ id, action, boardId: boardOf.get(id) }),
      );
    }
    const times = await changedAt(ctx);
    const touched = [...boardOf.keys()].filter((id) => times.get(id) !== timesBefore.get(id));
    // What comes back from the trash is as old as it was.
    expect(touched.sort(), name).toEqual(patch.delete ? [] : undone.sort());
    for (const id of touched) expect(times.get(id), name).toBe(ctx.now().toISOString());

    if (patch.delete) for (const all of [before, after]) all.rest.pop();
    expect(after, name).toEqual(before);
    later();
  }
}, 40_000);

it("leaves what others changed since, and brings back the rest", async () => {
  const { ctx, one, labels, tasks, later } = await world();
  const { pick, maybe } = numbers(3);
  const fields = ["priority", "stageId", "dueAt", "labels"] as const;
  for (let round = 0; round < 6; round++) {
    const top = (await contents(ctx)).tasks.filter((task) => !task.parentTaskId).map(({ id }) => id);
    const before = await contents(ctx);
    const { batchId } = await bulkUpdateTasks(ctx, top, {
      // Nothing that somebody else sets below, which could not be told apart.
      priority: "normal",
      stageId: pick(one.stages.slice(0, -1)).id,
      dueAt: `2026-08-${10 + round}`,
      addLabelIds: labels,
    });
    later();
    const changed = new Set<string>();
    for (const id of top) {
      if (!maybe(0.6)) continue;
      const field = pick(fields);
      changed.add(`${id}:${field}`);
      if (field === "priority") await updateTask(ctx, id, { priority: "high" });
      if (field === "stageId") await updateTask(ctx, id, { stageId: one.stages.at(-1)?.id as string });
      if (field === "dueAt") await updateTask(ctx, id, { dueAt: `2026-09-${10 + round}` });
      if (field === "labels") await setTaskLabels(ctx, id, []);
    }
    const between = await contents(ctx);
    const { skipped } = await undoBatch(ctx, String(batchId));
    const after = await contents(ctx);
    for (const id of top) {
      const rowIn = (all: typeof before) => all.tasks.find((task) => task.id === id);
      const labelsIn = (all: typeof before) => all.rest[0]?.filter((row) => row.includes(id));
      for (const [field, column] of [
        ["priority", "priority"],
        ["stageId", "stageId"],
        ["dueAt", "dueDate"],
      ] as const) {
        const from = changed.has(`${id}:${field}`) ? between : before;
        expect(rowIn(after)?.[column], `${id} ${field}`).toBe(rowIn(from)?.[column]);
      }
      expect(labelsIn(after)).toEqual(labelsIn(changed.has(`${id}:labels`) ? between : before));
    }
    expect(skipped.includes("priority")).toBe([...changed].some((key) => key.endsWith(":priority")));
    later();
  }
  expect(tasks).toHaveLength(14);
}, 40_000);

/** One board with tasks A, B and C, and a second board. */
async function abc() {
  let now = new Date("2026-06-01T08:00:00.000Z");
  const ctx = await createTestCtx({
    actor: "owner",
    role: "owner",
    now: () => {
      now = new Date(now.getTime() + 1_000);
      return now;
    },
  });
  const [one, two] = [await createBoard(ctx, { name: "One" }), await createBoard(ctx, { name: "Two" })];
  const add = async (title: string) => (await createTask(ctx, { title, boardId: one.id })).id;
  const [a, b, c] = [await add("A"), await add("B"), await add("C")];
  const undo = (batchId: string | null) => undoBatch(ctx, String(batchId));
  return { ctx, one, two, a, b, c, undo };
}
type Abc = Awaited<ReturnType<typeof abc>>;

it.each<[string, (w: Abc) => Promise<unknown>]>([
  ["would close a circle", ({ ctx, a, c }) => updateTask(ctx, c, { dependsOn: [a] })],
  [
    "would close a longer circle",
    async ({ ctx, one, a, c }) => {
      const between = await createTask(ctx, { title: "D", boardId: one.id });
      await updateTask(ctx, c, { dependsOn: [between.id] });
      await updateTask(ctx, between.id, { dependsOn: [a] });
    },
  ],
  ["is a subtask now", ({ ctx, a, c }) => moveTask(ctx, c, { parentTaskId: a })],
  ["is the parent now", ({ ctx, a, c }) => moveTask(ctx, a, { parentTaskId: c })],
  ["is on another board", ({ ctx, two, c }) => moveTask(ctx, c, { boardId: two.id })],
])("does not bring back a dependency that %s, and keeps the others", async (_, change) => {
  const world = await abc();
  const { ctx, a, b, c, undo } = world;
  await updateTask(ctx, a, { dependsOn: [b, c] });
  const { batchId } = await bulkUpdateTasks(ctx, [a], { removeDependsOn: [b, c] });
  await change(world);
  expect(await undo(batchId)).toMatchObject({ status: "partially_undone", skipped: ["dependsOn"] });
  expect((await getTask(ctx, a))?.dependsOn.map((task) => task.id)).toEqual([b]);
});

it("brings back only choices that the properties still have", async () => {
  const { ctx, one, two, a, b, undo } = await abc();
  const options = [{ name: "Red" }, { name: "Blue" }];
  const colour = await createProperty(ctx, one.id, { name: "Colour", type: "select", options });
  const tags = await createProperty(ctx, one.id, { name: "Tags", type: "multi_select", options });
  const [red, blue] = colour.options.map((option) => option.id);
  const tagIds = tags.options.map((option) => option.id);
  await updateTask(ctx, a, { properties: { [colour.id]: red, [tags.id]: tagIds } });
  await updateTask(ctx, b, { properties: { [colour.id]: blue, [tags.id]: tagIds.slice(1) } });
  const { batchId } = await bulkUpdateTasks(ctx, [a, b], { boardId: two.id });
  await updateProperty(ctx, colour.id, { options: colour.options.slice(1) });
  await updateProperty(ctx, tags.id, { options: tags.options.slice(1) });
  expect(await undo(batchId)).toMatchObject({ status: "partially_undone", skipped: ["properties"] });
  expect((await getTask(ctx, a))?.properties).toEqual({ [tags.id]: tagIds.slice(1) });
  expect((await getTask(ctx, b))?.properties).toEqual({ [colour.id]: blue, [tags.id]: tagIds.slice(1) });
});

it("takes along a subtask that was added since, without what its new board does not have", async () => {
  const { ctx, one, two, a, undo } = await abc();
  const { batchId } = await bulkUpdateTasks(ctx, [a], { boardId: two.id });
  const label = await createLabel(ctx, two.id, { name: "Only here" });
  const size = await createProperty(ctx, two.id, { name: "Size", type: "text" });
  const child = await createTask(ctx, {
    title: "New",
    parentTaskId: a,
    labelIds: [label.id],
    properties: { [size.id]: "L" },
  });
  // Nothing of the batch is lost with it, so this is not a partial undo.
  expect(await undo(batchId)).toMatchObject({ status: "undone", skipped: [] });
  expect(await getTask(ctx, child.id)).toMatchObject({ boardId: one.id, labels: [], properties: {} });
});

it("gives a task a new number when its old one is taken", async () => {
  const { ctx, two, a, b, undo } = await abc();
  const old = (await getTask(ctx, a))?.number as number;
  const { batchId } = await bulkUpdateTasks(ctx, [a], { boardId: two.id });
  // Boards never give out a number twice, so only a repaired or imported database gets here.
  await ctx.ws.update(schema.tasks).set({ number: old }).where(eq(schema.tasks.id, b));
  expect(await undo(batchId)).toMatchObject({ status: "undone" });
  expect((await getTask(ctx, b))?.number).toBe(old);
  expect((await getTask(ctx, a))?.number).toBeGreaterThan(old);
});

it("ends a dependency from the board a task leaves, and says so in the history", async () => {
  const { ctx, two, a, undo } = await abc();
  const { batchId } = await bulkUpdateTasks(ctx, [a], { boardId: two.id });
  const stays = await createTask(ctx, { title: "Stays", boardId: two.id, dependsOn: [a] });
  expect(await undo(batchId)).toMatchObject({ status: "partially_undone", skipped: ["dependsOn"] });
  expect((await getTask(ctx, stays.id))?.dependsOn).toEqual([]);
  const [entry] = await listActivity(ctx, { taskId: stays.id, limit: 1 });
  expect(entry).toMatchObject({
    action: "task.depends_on_set",
    boardId: two.id,
    details: { from: [a], to: [], byMove: true },
  });
});

it("brings back a subtask with its parent when both were deleted together later", async () => {
  const { ctx, a, undo } = await abc();
  const child = await createTask(ctx, { title: "Child", parentTaskId: a });
  const { batchId } = await bulkUpdateTasks(ctx, [child.id, a], { delete: true });
  await restoreTask(ctx, a);
  await restoreTask(ctx, child.id);
  // Now the child is in the trash as a part of its parent, not by itself as in the batch.
  await deleteTask(ctx, a);
  expect(await undo(batchId)).toMatchObject({ status: "partially_undone", skipped: ["deletedAt"] });
  for (const id of [a, child.id]) expect(await getTask(ctx, id)).not.toBeNull();
});

it.each<[string, BulkPatch, (ctx: Ctx, id: string) => Promise<unknown>]>([
  ["reopened", { complete: true }, reopenTask],
  [
    "completed again",
    { complete: true },
    async (ctx, id) => [await reopenTask(ctx, id), await completeTask(ctx, id)],
  ],
])("leaves a task alone that was %s since", async (_, patch, change) => {
  const { ctx, a, b, undo } = await abc();
  const { batchId } = await bulkUpdateTasks(ctx, [a, b], patch);
  await change(ctx, a);
  const [mine, theirs] = [await getTask(ctx, b), await getTask(ctx, a)];
  expect(mine?.status).toBe("done");
  const { skipped } = await undo(batchId);
  expect(skipped.sort()).toEqual(["completedAt", "status"]);
  expect(await getTask(ctx, a)).toMatchObject({
    status: theirs?.status,
    completedAt: theirs?.completedAt,
    updatedAt: theirs?.updatedAt,
  });
  expect(await getTask(ctx, b)).toMatchObject({ status: "open", completedAt: null });
});

it("refuses to put off an update that something else in the same patch reads", async () => {
  const { ctx, one, two, a, b } = await abc();
  const collect = (patch: TaskPatch) =>
    tx(ctx, (ctx) => updateTaskInTx(ctx, a, { priority: "high", ...patch }, { collectUpdates: new Map() }));
  for (const patch of [
    { boardId: two.id },
    { stageId: one.stages[1]?.id },
    { parentTaskId: b },
    { position: 5 },
    { dependsOn: [b] },
    { addDependsOn: [b] },
    { removeDependsOn: [b] },
    { properties: {} },
    { notes: "New" },
  ] satisfies TaskPatch[]) {
    await expect(collect(patch), JSON.stringify(patch)).rejects.toThrow("cannot be collected");
  }
  await expect(collect({ dueAt: "2026-07-01" })).resolves.toMatchObject({ priority: "high" });
});

/** Counts what `run` sends to the database. */
async function queriesIn(ctx: Ctx, run: () => Promise<unknown>): Promise<number> {
  type Client = { query: (...args: unknown[]) => unknown; release: () => void };
  const pool = (testDb(ctx) as unknown as { $client: { connect: () => Promise<Client> } }).$client;
  const client = await pool.connect();
  const query = vi.spyOn(Object.getPrototypeOf(client) as Client, "query");
  client.release();
  try {
    query.mockClear();
    await run();
    return query.mock.calls.length;
  } finally {
    query.mockRestore();
  }
}

it("asks for many subtasks with labels and values in one go", async () => {
  const { ctx, one, two, a, b, undo } = await abc();
  const label = await createLabel(ctx, one.id, { name: "Bug" });
  const size = await createProperty(ctx, one.id, { name: "Size", type: "text" });
  // With the same property there, the values go along and back again.
  await createProperty(ctx, two.id, { name: "Size", type: "text" });
  const addBelow = async (parentTaskId: string, count: number, firstNumber: number) => {
    const ids = Array.from({ length: count }, (_, index) => `${parentTaskId}-${index}`);
    const rows = ids.map((id, index) => ({ id, boardId: one.id, parentTaskId, number: firstNumber + index }));
    await ctx.ws.insert(schema.tasks).values(rows);
    await ctx.ws.insert(schema.taskLabels).values(ids.map((taskId) => ({ taskId, labelId: label.id })));
    const values = ids.map((taskId, index) => ({ taskId, propertyId: size.id, value: `v${index}` }));
    await ctx.ws.insert(schema.taskPropertyValues).values(values);
    return ids;
  };
  const asked = async (root: string, ids: string[]) => {
    const { batchId } = await bulkUpdateTasks(ctx, [root], { boardId: two.id });
    let status = "";
    const count = await queriesIn(ctx, async () => {
      ({ status } = await undo(batchId));
    });
    expect(status).toBe("undone");
    const back = await ctx.ws.select().from(schema.tasks).where(inArray(schema.tasks.id, ids));
    expect(back.every((task) => task.boardId === one.id)).toBe(true);
    expect(
      await ctx.ws.select().from(schema.taskLabels).where(inArray(schema.taskLabels.taskId, ids)),
    ).toHaveLength(ids.length);
    return count;
  };
  const few = await asked(a, await addBelow(a, 5, 1_000));
  const many = await asked(b, await addBelow(b, 520, 2_000));
  // The second 500 costs each of these questions once more, and no task costs one of its own.
  expect(many - few).toBe(CHUNKED_QUESTIONS);
}, 40_000);

it("asks the database as often for many tasks as for a few", async () => {
  const ctx = await createTestCtx({ actor: "owner", role: "owner" });
  const [one, two] = [await createBoard(ctx, { name: "One" }), await createBoard(ctx, { name: "Two" })];
  const label = await createLabel(ctx, one.id, { name: "Bug" });
  const target = await createTask(ctx, { boardId: one.id, title: "Target" });
  const ids: string[] = [];
  for (let index = 0; index < 30; index++) {
    ids.push((await createTask(ctx, { boardId: one.id, title: `Task ${index}`, labelIds: [label.id] })).id);
  }
  const asked = async (count: number, patch: BulkPatch) => {
    const { batchId } = await bulkUpdateTasks(ctx, ids.slice(0, count), patch);
    return await queriesIn(ctx, async () => {
      expect((await undoBatch(ctx, String(batchId))).status).toBe("undone");
    });
  };
  for (const patch of [
    { priority: "high", assigneeId: ctx.userId, dueAt: "2026-07-01", removeLabelIds: [label.id] },
    { stageId: one.stages[1]?.id },
    { boardId: two.id },
    { addDependsOn: [target.id] },
    { complete: true },
  ] satisfies BulkPatch[]) {
    expect(await asked(30, patch), JSON.stringify(patch)).toBeLessThanOrEqual((await asked(3, patch)) + 2);
  }
  const history = await ctx.ws
    .select({ id: schema.taskActivity.id })
    .from(schema.taskActivity)
    .where(
      and(eq(schema.taskActivity.taskId, ids[0] as string), eq(schema.taskActivity.action, "task.updated")),
    );
  expect(history.length).toBeGreaterThan(5);
}, 40_000);
