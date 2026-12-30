import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import { logActivity } from "./activity";
import { firstStage } from "./boards";
import { removeOccurrence, spawnedByLastCompletion } from "./completion";
import { MAX_DEPENDENCIES, removeCrossBoardDependencies } from "./dependencies";
import { lockFound } from "./locks";
import { memberRole } from "./memberRole";
import { migrateTaskPropertyValues, propertyChangesOf } from "./properties";
import { reminderStateFor } from "./reminders";
import { activeUserIds, type BatchOp, dueColumns, dueFieldsOf, type TaskRow } from "./shared";
import { type DependencyEdge, type TaskChange, TaskEdits } from "./taskEdits";
import { allocateTaskNumbers, boardKeysFor } from "./taskIdentifiers";
import { getTaskRow, taskDescendantIds } from "./taskRows";
import { boardMoveReach } from "./tasks";
import { restoreBatch, trashedTaskIds } from "./trash";
import { chunks, isDict } from "./util";

const A = schema.tasks;
const D = schema.taskDependencies;
const P = schema.boardProperties;
const V = schema.taskPropertyValues;
const L = schema.taskLabels;

export type BatchUndoResult = {
  undone: boolean;
  tasks: number;
  skipped: string[];
  status: "undone" | "partially_undone" | "already_undone";
};

/** Fields that go back by themselves; `undoBatch` has a rule of its own for each of the others. */
const SIMPLE_FIELDS = new Set([
  "stageId",
  "recurrence",
  "recurrenceDay",
  "recurrenceClock",
  "priority",
  "remindOffset",
  "position",
  "remindedAt",
  "reminderSeenAt",
]);

/** Ops whose undo changes more than the task's own fields. */
const STRUCTURE_FIELDS = new Set([
  "boardId",
  "dependsOn",
  "__trash_batch",
  "__stage_restore",
  "__stage_delete_move",
]);

const isId = (value: unknown): value is string => typeof value === "string";
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Locks a batch and everything its undo reads or changes, and returns the batch. It comes before the
 * boards because nothing but another undo of the same batch ever waits for it.
 */
async function lockForUndo(ctx: Ctx, batchId: string) {
  const [batch] = await ctx.ws
    .select()
    .from(schema.taskBatches)
    .where(eq(schema.taskBatches.id, batchId))
    .for("update");
  if (!batch) throw new ServiceError("not_found", "Batch not found");
  const { ops } = batch;
  const taskIds = [...new Set(ops.map((op) => op.taskId))];
  const moved = ops.filter((op) => op.field === "boardId");
  const spawnedIds = ops.flatMap((op) => (op.field === "__spawned" && isId(op.to) ? [op.to] : []));
  const boards = moved.map((op) => op.from).filter(isId);
  for (const op of ops) {
    if (op.field !== "__stage_restore") continue;
    const [stage] = await ctx.ws
      .select({ boardId: schema.boardStages.boardId })
      .from(schema.boardStages)
      .where(eq(schema.boardStages.id, op.taskId));
    if (stage) boards.push(stage.boardId);
  }
  const movedIds = moved.map((op) => op.taskId);
  const trashIds = ops.flatMap((op) => (op.field === "__trash_batch" && isId(op.to) ? [op.to] : []));
  const find = async () => [
    ...taskIds,
    ...(await trashedTaskIds(ctx, trashIds)),
    ...spawnedIds,
    ...(await taskDescendantIds(ctx, spawnedIds)),
    ...(await boardMoveReach(ctx, movedIds)),
  ];
  const board = ops.some((op) => STRUCTURE_FIELDS.has(op.field)) ? "change" : "share";
  await lockFound(ctx, find, { board, boards });
  return batch;
}

type Stage = { id: string; boardId: string; deletedAt: string | null };

async function stagesById(ctx: Ctx, ids: Iterable<unknown>): Promise<Map<string, Stage>> {
  const S = schema.boardStages;
  const out = new Map<string, Stage>();
  for (const chunk of chunks([...new Set(ids)].filter(isId))) {
    const rows = await ctx.ws
      .select({ id: S.id, boardId: S.boardId, deletedAt: S.deletedAt })
      .from(S)
      .where(inArray(S.id, chunk));
    for (const row of rows) out.set(row.id, row);
  }
  return out;
}

async function labelIdsByTask(ctx: Ctx, taskIds: Iterable<string>): Promise<Map<string, string[]>> {
  const out = new Map([...taskIds].map((id): [string, string[]] => [id, []]));
  for (const chunk of chunks([...out.keys()])) {
    const rows = await ctx.ws
      .select({ taskId: L.taskId, labelId: L.labelId })
      .from(L)
      .where(inArray(L.taskId, chunk));
    for (const row of rows) out.get(row.taskId)?.push(row.labelId);
  }
  for (const ids of out.values()) ids.sort();
  return out;
}

async function propertyValuesByTask(
  ctx: Ctx,
  taskIds: Iterable<string>,
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map([...taskIds].map((id): [string, Record<string, unknown>] => [id, {}]));
  for (const chunk of chunks([...out.keys()])) {
    const rows = await ctx.ws
      .select({ taskId: V.taskId, propertyId: V.propertyId, value: V.value })
      .from(V)
      .where(inArray(V.taskId, chunk))
      .orderBy(sql`${V.propertyId} collate "C" asc`);
    for (const { taskId, propertyId, value } of rows) {
      const values = out.get(taskId);
      if (values) values[propertyId] = value;
    }
  }
  return out;
}

async function dependencyIdsByTask(ctx: Ctx, taskIds: Iterable<string>): Promise<Map<string, string[]>> {
  const out = new Map([...taskIds].map((id): [string, string[]] => [id, []]));
  for (const chunk of chunks([...out.keys()])) {
    const rows = await ctx.ws
      .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
      .from(D)
      .where(inArray(D.taskId, chunk));
    for (const row of rows) out.get(row.taskId)?.push(row.dependsOnId);
  }
  for (const ids of out.values()) ids.sort();
  return out;
}

const definitionsById = async (ctx: Ctx, ids: string[]) =>
  new Map(
    (
      await Promise.all(
        chunks([...new Set(ids)]).map((chunk) => ctx.ws.select().from(P).where(inArray(P.id, chunk))),
      )
    )
      .flat()
      .map((def) => [def.id, def]),
  );

/**
 * The dependencies of some tasks, with all that lies behind them, so that many can be restored one
 * after the other without asking the database each time whether one would close a circle.
 */
class Dependencies {
  private readonly byTask = new Map<string, string[]>();
  private boardKeys = new Map<string, string>();

  constructor(
    private readonly ctx: Ctx,
    private readonly edits: TaskEdits,
  ) {}

  async load(taskIds: string[], wantedIds: string[]): Promise<void> {
    await this.edits.loadWithParents([...taskIds, ...wantedIds]);
    for (let next = [...new Set([...taskIds, ...wantedIds])]; next.length; ) {
      const found = await dependencyIdsByTask(this.ctx, next);
      for (const [id, targets] of found) this.byTask.set(id, targets);
      const targets = [...new Set([...found.values()].flat())];
      await this.edits.load(targets);
      next = targets.filter((id) => !this.byTask.has(id) && this.isLive(id));
    }
    const named = [...wantedIds, ...taskIds.flatMap((id) => this.byTask.get(id) ?? [])];
    this.boardKeys = await boardKeysFor(
      this.ctx,
      named.flatMap((id) => this.edits.row(id)?.boardId ?? []),
    );
  }

  /** A task as the history names it. */
  refOf(id: string): { id: string; identifier: string; title: string | null } {
    const row = this.edits.row(id);
    if (!row) return { id, identifier: id, title: null };
    return {
      id,
      identifier: taskIdentifierOf(this.boardKeys.get(row.boardId) ?? "TSK", row.number),
      title: row.title,
    };
  }

  private isLive(id: string): boolean {
    return this.edits.row(id)?.deletedAt === null;
  }

  private reaches(fromId: string, toId: string): boolean {
    const seen = new Set([fromId]);
    for (const id of seen) {
      if (id === toId) return true;
      if (!this.isLive(id)) continue;
      for (const next of this.byTask.get(id) ?? []) if (this.isLive(next)) seen.add(next);
    }
    return false;
  }

  /** Whether `id` is `rootId` itself or below it. */
  private isBelow(rootId: string, id: string): boolean {
    const seen = new Set<string>();
    for (let at: string | null = id; at && !seen.has(at); at = this.edits.row(at)?.parentTaskId ?? null) {
      if (at === rootId) return true;
      seen.add(at);
    }
    return false;
  }

  /** Gives a task the dependencies in `ids` that are still possible, and says which are not. */
  restore(task: TaskRow, ids: string[]) {
    const before = this.byTask.get(task.id) ?? [];
    const after: string[] = [];
    let isComplete = true;
    for (const id of new Set(ids)) {
      const isPossible =
        after.length < MAX_DEPENDENCIES &&
        this.edits.row(id)?.boardId === task.boardId &&
        !this.isBelow(task.id, id) &&
        !this.isBelow(id, task.id) &&
        !this.reaches(id, task.id);
      if (isPossible) after.push(id);
      else isComplete = false;
    }
    after.sort();
    this.byTask.set(task.id, after);
    const added = after.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !after.includes(id));
    return { before, after, added, removed, isComplete };
  }
}

type MovedBack = {
  taskId: string;
  fromBoardId: string;
  fromNumber: number;
  toBoardId: string;
  toNumber: number;
};

/** The tasks that a batch moved to another board, with everything below them, on their way back. */
class BoardMoves {
  private readonly childIds = new Map<string, string[]>();
  private readonly originalNumbers = new Map<string, number>();
  /** Numbers in use, as `board:number`, as far as a returning task wants one. */
  private readonly usedNumbers = new Set<string>();
  private readonly edges = new Map<string, DependencyEdge>();
  private readonly oldIdentifiers: Array<{ boardId: string; number: number; taskId: string }> = [];
  /** Dependencies that ended because their two tasks are on different boards now. */
  readonly endedEdges: DependencyEdge[] = [];

  constructor(
    private readonly ctx: Ctx,
    private readonly edits: TaskEdits,
    private readonly nowIso: string,
    /** The board each moved task came from. */
    private readonly homeOf: ReadonlyMap<string, string>,
    private readonly batchId: string,
  ) {}

  async load(ops: BatchOp[]): Promise<void> {
    if (!this.homeOf.size) return;
    const { ctx, edits } = this;
    const rootIds = [...this.homeOf.keys()];
    const ids = [...new Set([...rootIds, ...(await taskDescendantIds(ctx, rootIds))])];
    await edits.load(ids);
    for (const id of ids) {
      const parentId = edits.row(id)?.parentTaskId;
      if (!parentId) continue;
      const siblings = this.childIds.get(parentId);
      if (siblings) siblings.push(id);
      else this.childIds.set(parentId, [id]);
    }
    for (const op of ops) {
      if (op.field === "__board_number" && typeof op.from === "number") {
        this.originalNumbers.set(op.taskId, op.from);
      }
    }
    const boardIds = [...new Set(this.homeOf.values())];
    for (const chunk of chunks([...new Set(this.originalNumbers.values())])) {
      const rows = await ctx.ws
        .select({ boardId: A.boardId, number: A.number })
        .from(A)
        .where(and(inArray(A.boardId, boardIds), inArray(A.number, chunk)));
      for (const row of rows) this.usedNumbers.add(`${row.boardId}:${row.number}`);
    }
    for (const chunk of chunks(ids)) {
      const rows = await ctx.ws
        .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
        .from(D)
        .where(or(inArray(D.taskId, chunk), inArray(D.dependsOnId, chunk)));
      for (const row of rows) this.edges.set(`${row.taskId}>${row.dependsOnId}`, row);
    }
  }

  /** Everything below a task, in stable order. */
  below(id: string): string[] {
    const seen = new Set<string>();
    const add = (parentId: string) => {
      for (const childId of this.childIds.get(parentId) ?? []) {
        if (seen.has(childId)) continue;
        seen.add(childId);
        add(childId);
      }
    };
    add(id);
    return [...seen].sort();
  }

  /**
   * Moves a subtree back to `boardId`. Tasks of the batch get their old numbers where these are free.
   * Those that were added since get new ones, and like in any move lose what the board does not have.
   */
  async back(rootId: string, boardId: string): Promise<MovedBack[]> {
    const { ctx, edits } = this;
    const ids = [...new Set([rootId, ...this.below(rootId)])];
    const rows = ids.map((id) => edits.row(id)).filter((row) => row !== null);
    const kept = new Map<string, number>();
    for (const { id } of rows) {
      const number = this.homeOf.get(id) === boardId ? this.originalNumbers.get(id) : undefined;
      if (number === undefined || this.usedNumbers.has(`${boardId}:${number}`)) continue;
      this.usedNumbers.add(`${boardId}:${number}`);
      kept.set(id, number);
    }
    const fresh = await allocateTaskNumbers(ctx, boardId, rows.length - kept.size);
    const moved = rows.map((row) => {
      const toNumber = kept.get(row.id) ?? (fresh.shift() as number);
      this.oldIdentifiers.push({ boardId: row.boardId, number: row.number, taskId: row.id });
      this.usedNumbers.delete(`${row.boardId}:${row.number}`);
      this.usedNumbers.add(`${boardId}:${toNumber}`);
      edits.change(row.id, { boardId, number: toNumber });
      return {
        taskId: row.id,
        fromBoardId: row.boardId,
        fromNumber: row.number,
        toBoardId: boardId,
        toNumber,
      };
    });

    const added = ids.filter((id) => !this.homeOf.has(id));
    const own = new Set(ids);
    const ended = [...this.edges].filter(([, edge]) => own.has(edge.taskId) !== own.has(edge.dependsOnId));
    if (added.length || ended.length) {
      await edits.write();
      if (added.length) {
        await ctx.ws.delete(L).where(inArray(L.taskId, added));
        await migrateTaskPropertyValues(ctx, added, boardId);
      }
      if (ended.length) await removeCrossBoardDependencies(ctx, ids);
      for (const [key, edge] of ended) {
        this.edges.delete(key);
        this.endedEdges.push(edge);
      }
    }
    for (const row of moved) {
      emitChange(ctx, { entity: "task", id: row.taskId, boardId, action: "updated" });
      edits.log({
        taskId: row.taskId,
        boardId,
        action: "task.updated",
        batchId: this.batchId,
        details: {
          changes: {
            boardId: { from: row.fromBoardId, to: boardId },
            number: { from: row.fromNumber, to: row.toNumber },
          },
        },
      });
    }
    return moved;
  }

  /** The numbers the tasks had until now still lead to them. */
  async writeOldIdentifiers(): Promise<void> {
    for (const chunk of chunks(this.oldIdentifiers, 5000)) {
      await this.ctx.ws
        .insert(schema.taskOldIdentifiers)
        .values(chunk.map((row) => ({ ...row, movedAt: this.nowIso })))
        .onConflictDoNothing();
    }
  }
}

/** The values a task had that still fit its board's properties. */
function valuesThatFit(
  previous: Record<string, unknown>,
  boardId: string,
  defs: Awaited<ReturnType<typeof definitionsById>>,
): { values: Record<string, unknown>; isComplete: boolean } {
  const values: Record<string, unknown> = {};
  let isComplete = true;
  for (const [propertyId, value] of Object.entries(previous)) {
    const def = defs.get(propertyId);
    if (!def || def.boardId !== boardId) {
      isComplete = false;
      continue;
    }
    if (value === null || value === undefined) continue;
    const isOption = (item: unknown) => def.options.some((option) => option.id === item);
    if (def.type === "select" && typeof value === "string") {
      if (isOption(value)) values[propertyId] = value;
      else isComplete = false;
    } else if (def.type === "multi_select" && Array.isArray(value)) {
      const kept = value.filter((item) => typeof item === "string" && isOption(item));
      if (kept.length !== value.length) isComplete = false;
      if (kept.length) values[propertyId] = kept;
    } else {
      values[propertyId] = value;
    }
  }
  return { values, isComplete };
}

/**
 * Applies a bulk batch's inverse operations, newest first. An operation whose field was edited again
 * after the batch is skipped and reported rather than silently overwritten.
 *
 * It reads what it needs for all tasks at once and collects the changes in `TaskEdits`. Bringing tasks
 * back from the trash and taking back a next repeat go one by one, since each is a cascade of its own.
 */
export async function undoBatch(ctx: Ctx, batchId: string): Promise<BatchUndoResult> {
  return await tx(ctx, async (ctx) => {
    const batch = await lockForUndo(ctx, batchId);
    if (batch.undoneAt) return { undone: false, tasks: 0, skipped: [], status: "already_undone" };
    const nowIso = ctx.now().toISOString();
    const skipped: string[] = [];
    const newestFirst = [...batch.ops].reverse();

    const stageRestore = batch.ops.find((op) => op.field === "__stage_restore");
    if (stageRestore && typeof stageRestore.to === "string") {
      const stage = (await stagesById(ctx, [stageRestore.taskId])).get(stageRestore.taskId);
      if (!stage) {
        skipped.push("stage");
      } else if (stage.deletedAt) {
        if (typeof stageRestore.from === "string" && stage.deletedAt !== stageRestore.from) {
          skipped.push("stage");
        } else {
          await restoreBatch(ctx, stageRestore.to);
        }
      }
    }

    const edits = new TaskEdits(ctx, nowIso);
    await edits.loadWithParents(batch.ops.map((op) => op.taskId));
    // What the operations compare against: everything as it was before any of them went back.
    const before = edits.loaded();
    const firstOps = new Map<string, BatchOp>();
    for (const op of batch.ops) {
      const key = `${op.taskId}:${op.field}`;
      if (!firstOps.has(key)) firstOps.set(key, op);
    }
    const opOf = (taskId: string, field: string) => firstOps.get(`${taskId}:${field}`);
    const idsWith = (field: string) => batch.ops.flatMap((op) => (op.field === field ? [op.taskId] : []));
    const labelsBefore = await labelIdsByTask(ctx, idsWith("labels"));
    const valuesBefore = await propertyValuesByTask(ctx, idsWith("__properties"));
    const dependenciesBefore = await dependencyIdsByTask(ctx, idsWith("dependsOn"));
    const formerAssigneeIds = [
      ...new Set(batch.ops.flatMap((op) => (op.field === "assigneeId" && isId(op.from) ? [op.from] : []))),
    ];
    // Nobody who gets a task back here is turned off or removed before it is written.
    await activeUserIds(ctx, formerAssigneeIds);
    // A person who is turned off may get the task back, one who left the workspace may not.
    const mayGetBack = await memberRole(ctx, formerAssigneeIds, { includeDisabled: true });
    const trashOps = batch.ops.filter((op) => op.field === "__trash_batch" && isId(op.to));
    const undoneDeleteTasks = new Set(
      await trashedTaskIds(
        ctx,
        trashOps.filter((op) => before.get(op.taskId)?.deletedAt).map((op) => String(op.to)),
      ),
    );
    const homeOf = new Map(
      batch.ops.flatMap((op): [string, string][] =>
        op.field === "boardId" && isId(op.from) ? [[op.taskId, op.from]] : [],
      ),
    );

    const tasks = new Set<string>();
    const reportedSkipped = new Set<string>();
    const skipOp = (field: string, taskId: string) => {
      const key = `${taskId}:${field}`;
      if (reportedSkipped.has(key)) return;
      reportedSkipped.add(key);
      skipped.push(field);
    };
    const undone = (row: TaskRow, changes: Record<string, unknown>, more: Record<string, unknown> = {}) => {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "updated" });
      const details = { changes, ...more };
      edits.log({ taskId: row.id, boardId: row.boardId, action: "task.updated", batchId, details });
    };
    const completionOps = (taskId: string) => ({
      statusOp: opOf(taskId, "status"),
      completedAtOp: opOf(taskId, "completedAt"),
    });
    /** Whether nobody completed or reopened the task since. Its time says so alone: both set it, always. */
    const completionMatches = (snap: TaskRow): boolean => {
      const { completedAtOp } = completionOps(snap.id);
      return completedAtOp === undefined || isSame(snap.completedAt, completedAtOp.to);
    };
    /** Whether the task did not get back to the board that its labels and the like belong to. */
    const isElsewhere = (row: TaskRow) => homeOf.has(row.id) && homeOf.get(row.id) !== row.boardId;

    const moves = new BoardMoves(ctx, edits, nowIso, homeOf, batchId);
    await moves.load(batch.ops);
    const movedBackIds = new Set<string>();
    const movedWithParent: string[] = [];
    const homeIds = [...new Set(homeOf.values())];
    const liveHomes = new Set(
      (homeIds.length
        ? await ctx.ws
            .select({ id: schema.boards.id, deletedAt: schema.boards.deletedAt })
            .from(schema.boards)
            .where(inArray(schema.boards.id, homeIds))
        : []
      )
        .filter((board) => !board.deletedAt)
        .map((board) => board.id),
    );
    const hasMovedParent = (row: TaskRow): boolean => {
      const seen = new Set<string>();
      for (let id = row.parentTaskId; id && !seen.has(id); id = before.get(id)?.parentTaskId ?? null) {
        if (homeOf.has(id)) return true;
        seen.add(id);
      }
      return false;
    };
    for (const op of newestFirst) {
      if (op.field !== "boardId" || !isId(op.from)) continue;
      tasks.add(op.taskId);
      const snap = before.get(op.taskId);
      if (!snap) continue;
      if (hasMovedParent(snap)) {
        movedWithParent.push(op.taskId);
        continue;
      }
      if (!isSame(snap.boardId, op.to) || !liveHomes.has(op.from)) {
        skipOp(op.field, op.taskId);
        continue;
      }
      if (snap.parentTaskId && before.get(snap.parentTaskId)?.boardId !== op.from) {
        skipOp(op.field, op.taskId);
        for (const taskId of moves.below(op.taskId)) if (homeOf.has(taskId)) skipOp(op.field, taskId);
        continue;
      }
      for (const { taskId } of await moves.back(op.taskId, op.from)) {
        tasks.add(taskId);
        movedBackIds.add(taskId);
      }
    }
    await moves.writeOldIdentifiers();

    const stages = await stagesById(
      ctx,
      batch.ops.flatMap((op) => {
        if (op.field === "stageId") return [op.from];
        return op.field === "__stage_delete_move" ? [(op.from as { stageId: string }).stageId] : [];
      }),
    );
    const liveStage = (id: string): Stage | null => {
      const stage = stages.get(id);
      return stage && !stage.deletedAt ? stage : null;
    };
    const previousIds = (field: string) =>
      batch.ops.flatMap((op) => (op.field === field && Array.isArray(op.from) ? op.from.map(String) : []));
    const labelsNow = await labelIdsByTask(ctx, idsWith("labels"));
    const labelBoards = new Map<string, string>();
    for (const chunk of chunks([...new Set(previousIds("labels"))])) {
      const rows = await ctx.ws
        .select({ id: schema.labels.id, boardId: schema.labels.boardId })
        .from(schema.labels)
        .where(inArray(schema.labels.id, chunk));
      for (const row of rows) labelBoards.set(row.id, row.boardId);
    }
    const definitions = await definitionsById(
      ctx,
      batch.ops.flatMap((op) =>
        op.field === "__properties"
          ? [
              ...Object.keys(isDict(op.from) ? op.from : {}),
              ...Object.keys(valuesBefore.get(op.taskId) ?? {}),
            ]
          : [],
      ),
    );
    const dependencies = new Dependencies(ctx, edits);
    await dependencies.load(idsWith("dependsOn"), previousIds("dependsOn"));
    /** The reminder that goes with a restored date or offset, unless the batch says itself what it was. */
    const reminderAfter = (row: TaskRow, dueAt: string | null, remindOffset: number | null): TaskChange => {
      const isRecorded = opOf(row.id, "remindedAt") || opOf(row.id, "reminderSeenAt");
      return isRecorded || row.status !== "open" ? {} : reminderStateFor(ctx, dueAt, remindOffset, ctx.now());
    };
    /** Two fields that only make sense together, the newer one first. */
    const skipBoth = (op: BatchOp, other: string) => {
      skipOp(op.field, op.taskId);
      if (opOf(op.taskId, other)) skipOp(other, op.taskId);
    };

    for (const op of newestFirst) {
      if (op.field === "boardId" || op.field === "__stage_restore" || op.field === "__board_number") continue;
      tasks.add(op.taskId);
      const snap = before.get(op.taskId) ?? null;
      const current = edits.row(op.taskId);

      if (op.field === "__stage_delete_move") {
        const from = op.from as { stageId: string; boardId: string; position: number };
        const to = op.to as { stageId: string; position: number };
        if (
          !snap ||
          !current ||
          snap.deletedAt ||
          snap.boardId !== from.boardId ||
          snap.stageId !== to.stageId ||
          snap.position !== to.position ||
          !liveStage(from.stageId)
        ) {
          skipped.push("stageId");
          continue;
        }
        edits.change(op.taskId, { stageId: from.stageId, position: from.position });
        undone(current, {
          stageId: { from: current.stageId, to: from.stageId },
          position: { from: current.position, to: from.position },
        });
        continue;
      }

      if (op.field === "__trash_batch") {
        if (!current?.deletedAt) {
          skipped.push("deletedAt");
          continue;
        }
        if (!isId(op.to)) continue;
        await edits.write();
        await restoreBatch(ctx, op.to);
        edits.markRestored(op.to);
        continue;
      }

      if (op.field === "__spawned") {
        if (!current || current.nextTaskId !== op.to || !snap || !completionMatches(snap)) {
          skipped.push("nextTaskId");
          continue;
        }
        const occurrence = isId(op.to) ? await getTaskRow(ctx, op.to) : null;
        const isTakenBack =
          !occurrence ||
          ((await spawnedByLastCompletion(ctx, op.taskId, occurrence.id)) &&
            (await removeOccurrence(ctx, occurrence.id)));
        if (!isTakenBack) {
          skipped.push("nextTaskId");
          continue;
        }
        // Without a line in the history: there is nothing left that it could name.
        edits.change(op.taskId, { nextTaskId: null });
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
        continue;
      }

      if (op.field === "__properties") {
        const values = valuesBefore.get(op.taskId) ?? {};
        if (
          !snap ||
          !current ||
          isElsewhere(current) ||
          JSON.stringify(values) !== JSON.stringify(isDict(op.to) ? op.to : {})
        ) {
          skipOp("properties", op.taskId);
          continue;
        }
        const previous = valuesThatFit(isDict(op.from) ? op.from : {}, current.boardId, definitions);
        if (!previous.isComplete) skipOp("properties", op.taskId);
        edits.setProperties(op.taskId, previous.values);
        const changes = propertyChangesOf(definitions, values, previous.values);
        undone(current, Object.keys(changes).length ? { properties: changes } : {});
        continue;
      }

      if (op.field === "dependsOn") {
        const expected = Array.isArray(op.to) ? op.to.map(String).sort() : [];
        if (
          !snap ||
          !current ||
          isElsewhere(current) ||
          !isSame(dependenciesBefore.get(op.taskId) ?? [], expected)
        ) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const change = dependencies.restore(current, Array.isArray(op.from) ? op.from.map(String) : []);
        if (!change.isComplete) skipOp(op.field, op.taskId);
        if (!change.added.length && !change.removed.length) continue;
        edits.changeDependencies(op.taskId, change);
        edits.log({
          taskId: op.taskId,
          boardId: current.boardId,
          action: "task.depends_on_set",
          batchId,
          details: {
            from: change.before,
            to: change.after,
            fromTasks: change.before.map((id) => dependencies.refOf(id)),
            toTasks: change.after.map((id) => dependencies.refOf(id)),
          },
        });
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
        for (const id of [...change.added, ...change.removed].sort()) {
          const row = edits.row(id);
          if (!row || row.deletedAt) continue;
          emitChange(ctx, { entity: "task", id, boardId: row.boardId, action: "updated" });
        }
        continue;
      }

      if (op.field === "labels") {
        const expected = Array.isArray(op.to) ? op.to.map(String).sort() : [];
        if (
          !snap ||
          !current ||
          isElsewhere(current) ||
          !isSame(labelsBefore.get(op.taskId) ?? [], expected)
        ) {
          skipOp(op.field, op.taskId);
          continue;
        }
        const wanted = [...new Set(Array.isArray(op.from) ? op.from.map(String) : [])];
        const labelIds = wanted.filter((id) => labelBoards.get(id) === current.boardId).sort();
        if (labelIds.length !== wanted.length) skipOp(op.field, op.taskId);
        const from = labelsNow.get(op.taskId) ?? [];
        if (isSame(from, labelIds)) continue;
        edits.setLabels(op.taskId, labelIds);
        emitChange(ctx, { entity: "task", id: op.taskId, boardId: current.boardId, action: "updated" });
        edits.log({
          taskId: op.taskId,
          boardId: current.boardId,
          action: "task.labels_set",
          details: { from, to: labelIds },
        });
        continue;
      }

      if (!snap || !current) continue;

      if (op.field === "dueAt" || op.field === "dueHasTime") {
        const due = dueFieldsOf(snap);
        const dueAtOp = opOf(op.taskId, "dueAt");
        const hasTimeOp = opOf(op.taskId, "dueHasTime");
        if (
          (dueAtOp && !isSame(due.dueAt, dueAtOp.to)) ||
          (hasTimeOp && !isSame(due.dueHasTime, hasTimeOp.to))
        ) {
          skipBoth(op, op.field === "dueAt" ? "dueHasTime" : "dueAt");
          continue;
        }
        const dueAt = dueAtOp ? (dueAtOp.from as string | null) : due.dueAt;
        const hasTime = hasTimeOp ? Boolean(hasTimeOp.from) : due.dueHasTime;
        edits.change(op.taskId, {
          ...dueColumns(dueAt, hasTime),
          ...(op.field === "dueAt" ? reminderAfter(current, dueAt, current.remindOffset) : {}),
        });
        undone(current, {
          [op.field]: { from: op.field === "dueAt" ? due.dueAt : due.dueHasTime, to: op.from },
        });
        continue;
      }

      if (op.field === "status" || op.field === "completedAt") {
        if (!completionMatches(snap)) {
          skipBoth(op, op.field === "status" ? "completedAt" : "status");
          continue;
        }
        const { statusOp, completedAtOp } = completionOps(op.taskId);
        const status = statusOp ? (statusOp.from as "open" | "done") : snap.status;
        const completedAt = completedAtOp ? (completedAtOp.from as string | null) : snap.completedAt;
        if (status === "open" && snap.status === "done") edits.reopenQuestions(op.taskId, snap.completedAt);
        edits.change(op.taskId, { status, completedAt });
        undone(current, { [op.field]: { from: snap[op.field], to: op.from } });
        continue;
      }

      if (op.field === "assigneeId") {
        const to = isId(op.from) ? op.from : null;
        if (!isSame(snap.assigneeId, op.to) || (to !== null && !mayGetBack.has(to))) {
          skipOp(op.field, op.taskId);
          continue;
        }
        edits.change(op.taskId, {
          assigneeId: to,
          assignedAt: to ? nowIso : null,
          assignedBy: to ? ctx.actor : null,
          assignmentSeenAt: to ? nowIso : null,
        });
        undone(current, { assigneeId: { from: current.assigneeId, to } }, { undo: true });
        continue;
      }

      if (!SIMPLE_FIELDS.has(op.field)) continue;
      const value = (snap as Record<string, unknown>)[op.field];
      const isReminder = op.field === "remindedAt" || op.field === "reminderSeenAt";
      if (
        (isReminder && trashOps.length > 0 && !undoneDeleteTasks.has(op.taskId)) ||
        !isSame(value, op.to) ||
        (op.field === "stageId" && isId(op.from) && liveStage(op.from)?.boardId !== current.boardId)
      ) {
        skipOp(op.field, op.taskId);
        continue;
      }
      edits.change(op.taskId, {
        [op.field]: op.from,
        ...(op.field === "remindOffset"
          ? reminderAfter(current, dueFieldsOf(current).dueAt, op.from as number | null)
          : {}),
      } as TaskChange);
      undone(current, { [op.field]: { from: value, to: op.from } });
    }

    await edits.write();

    const presentNow = await dependencyIdsByTask(
      ctx,
      moves.endedEdges.map((edge) => edge.taskId),
    );
    for (const { taskId, dependsOnId } of moves.endedEdges) {
      const to = opOf(taskId, "dependsOn")?.to;
      const isOfBatch = Array.isArray(to) && to.map(String).includes(dependsOnId);
      if (!isOfBatch && !presentNow.get(taskId)?.includes(dependsOnId)) skipOp("dependsOn", taskId);
    }
    for (const taskId of movedWithParent) {
      const row = edits.row(taskId);
      if (row && row.boardId !== homeOf.get(taskId)) skipOp("boardId", taskId);
    }

    const topRows = [...movedBackIds].flatMap((id) => edits.row(id) ?? []).filter((row) => !row.parentTaskId);
    const stagesNow = await stagesById(
      ctx,
      topRows.map((row) => row.stageId),
    );
    const firstStages = new Map<string, string | null>();
    for (const row of topRows) {
      const stage = row.stageId ? stagesNow.get(row.stageId) : undefined;
      if (stage && !stage.deletedAt && stage.boardId === row.boardId) continue;
      if (!firstStages.has(row.boardId)) {
        firstStages.set(row.boardId, (await firstStage(ctx, row.boardId))?.id ?? null);
      }
      const stageId = firstStages.get(row.boardId) ?? null;
      if (stageId === row.stageId) continue;
      skipOp("stageId", row.id);
      edits.change(row.id, { stageId });
      undone(row, { stageId: { from: row.stageId, to: stageId } });
    }
    await edits.write();

    await dropWhatOtherBoardsHave(ctx, [...tasks], nowIso, skipOp);
    if (movedBackIds.size) await dropDependenciesAcrossBoards(ctx, [...tasks], nowIso, skipOp);
    await ctx.ws
      .update(schema.taskBatches)
      .set({ undoneAt: nowIso })
      .where(eq(schema.taskBatches.id, batchId));
    await logActivity(ctx, {
      action: "task.batch_undone",
      batchId,
      details: { tasks: tasks.size, skipped },
    });
    return {
      undone: true,
      tasks: tasks.size,
      skipped,
      status: skipped.length ? "partially_undone" : "undone",
    };
  });
}

type SkipOp = (field: string, taskId: string) => void;

/** Takes labels and property values off the tasks whose board does not have them. */
async function dropWhatOtherBoardsHave(ctx: Ctx, taskIds: string[], nowIso: string, skipOp: SkipOp) {
  const badValues: Array<{ taskId: string; propertyId: string }> = [];
  const badLabels: Array<{ taskId: string; labelId: string }> = [];
  for (const chunk of chunks(taskIds)) {
    badValues.push(
      ...(await ctx.ws
        .select({ taskId: V.taskId, propertyId: V.propertyId })
        .from(V)
        .innerJoin(P, eq(P.id, V.propertyId))
        .innerJoin(A, eq(A.id, V.taskId))
        .where(and(inArray(V.taskId, chunk), ne(P.boardId, A.boardId)))),
    );
    badLabels.push(
      ...(await ctx.ws
        .select({ taskId: L.taskId, labelId: L.labelId })
        .from(L)
        .innerJoin(schema.labels, eq(schema.labels.id, L.labelId))
        .innerJoin(A, eq(A.id, L.taskId))
        .where(and(inArray(L.taskId, chunk), ne(schema.labels.boardId, A.boardId)))),
    );
  }
  const withValues = new Set(badValues.map((row) => row.taskId));
  const withLabels = new Set(badLabels.map((row) => row.taskId));
  for (const { taskId, propertyId } of badValues) {
    await ctx.ws.delete(V).where(and(eq(V.taskId, taskId), eq(V.propertyId, propertyId)));
  }
  for (const { taskId, labelId } of badLabels) {
    await ctx.ws.delete(L).where(and(eq(L.taskId, taskId), eq(L.labelId, labelId)));
  }
  for (const taskId of taskIds) {
    if (withValues.has(taskId)) skipOp("properties", taskId);
    if (withLabels.has(taskId)) skipOp("labels", taskId);
    if (withValues.has(taskId) || withLabels.has(taskId)) await touch(ctx, taskId, nowIso);
  }
}

async function dropDependenciesAcrossBoards(ctx: Ctx, taskIds: string[], nowIso: string, skipOp: SkipOp) {
  for (const chunk of chunks(taskIds)) {
    const placeholders = sql.join(
      chunk.map((id) => sql`${id}`),
      sql`, `,
    );
    const bad = await ctx.ws.execute<DependencyEdge>(
      (workspaceId) => sql`
      select d.task_id as "taskId", d.depends_on_id as "dependsOnId"
      from task_dependencies d
      join tasks a on a.workspace_id = d.workspace_id and a.id = d.task_id
      join tasks b on b.workspace_id = d.workspace_id and b.id = d.depends_on_id
      where d.workspace_id = ${workspaceId} and a.board_id <> b.board_id
        and (d.task_id in (${placeholders}) or d.depends_on_id in (${placeholders}))
    `,
    );
    for (const edge of bad.rows) {
      await ctx.ws.delete(D).where(and(eq(D.taskId, edge.taskId), eq(D.dependsOnId, edge.dependsOnId)));
      skipOp("dependsOn", edge.taskId);
      await touch(ctx, edge.taskId, nowIso);
    }
  }
}

async function touch(ctx: Ctx, taskId: string, nowIso: string): Promise<void> {
  const [row] = await ctx.ws
    .update(A)
    .set({ updatedAt: nowIso })
    .where(eq(A.id, taskId))
    .returning({ boardId: A.boardId });
  if (row) emitChange(ctx, { entity: "task", id: taskId, boardId: row.boardId, action: "updated" });
}
