import { closeDb, type Db, openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ensureTestWorkspace, useTestDb } from "@taskboard/database/testing";
import { eq, getTableColumns, getTableName, is, type SQL, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it, onTestFinished } from "vitest";
import * as agentSeen from "./agentSeen";
import { type Ctx, createCtx, tx } from "./ctx";
import * as activity from "./services/activity";
import * as agentActivity from "./services/agentActivity";
import * as boardAccess from "./services/boardAccess";
import * as boardDefaults from "./services/boardDefaults";
import * as boards from "./services/boards";
import * as idempotency from "./services/idempotency";
import * as labels from "./services/labels";
import * as locks from "./services/locks";
import * as memberRole from "./services/memberRole";
import * as properties from "./services/properties";
import * as recipients from "./services/recipients";
import * as shared from "./services/shared";
import * as stages from "./services/stages";
import * as taskIdentifiers from "./services/taskIdentifiers";
import * as taskRows from "./services/taskRows";
import * as trash from "./services/trash";
import * as util from "./services/util";
import * as settings from "./settings";
import * as sharedSettings from "./sharedSettings";

/**
 * Every converted function is called from workspace A with ids, keys and names of workspace B. It must
 * answer exactly as for something that does not exist, and change nothing in B. The functions come
 * from the modules' exports, so a new one fails here until it has a case.
 */

const MODULES = {
  activity,
  agentSeen,
  boardAccess,
  boardDefaults,
  boards,
  idempotency,
  labels,
  locks,
  memberRole,
  properties,
  recipients,
  settings,
  shared,
  sharedSettings,
  stages,
  taskIdentifiers,
  taskRows,
  trash,
  util,
};

/** Functions that only work with what they are given and never reach the database. */
const PURE = new Set([
  "boards.firstStage",
  "idempotency.idempotencyHash",
  "properties.normalizePropertyValue",
  "properties.parsePropertyFilterValue",
  "properties.readablePropertyValue",
  "shared.assignmentColumnsFor",
  "shared.diff",
  "shared.dueColumns",
  "shared.dueFieldsOf",
  "shared.normalizeNotes",
  "shared.toTask",
  "shared.toTaskCard",
  "shared.validatePriority",
  "shared.validateRecurrence",
  "shared.validateTitle",
  "sharedSettings.defaultTimezone",
  "sharedSettings.sharedSettingsOf",
  "trash.batchIdOf",
  "trash.isTrashType",
  "util.chunks",
  "util.isDict",
  "util.shownColumns",
]);

/** Names of one workspace's things. Those of "x" exist nowhere. */
const refsOf = (of: "a" | "b" | "x") => ({
  user: `user-${of}`,
  board: `board-${of}`,
  /** A second board, with a key that only this workspace uses. */
  other: `other-${of}`,
  key: `KEY${of.toUpperCase()}`,
  retiredKey: `OLD${of.toUpperCase()}`,
  trashedBoard: `gone-${of}`,
  stage: `stage-${of}`,
  stage2: `stage2-${of}`,
  trashedStage: `gonestage-${of}`,
  label: `label-${of}`,
  property: `property-${of}`,
  task: `task-${of}`,
  child: `child-${of}`,
  trashedTask: `gonetask-${of}`,
  comment: `comment-${of}`,
  idempotencyKey: `idem-${of}`,
});
type Refs = ReturnType<typeof refsOf>;

const AT = "2026-01-02T03:04:05.000Z";
const NOW = new Date("2026-01-10T00:00:00.000Z");
const OPTION = { id: "small", name: "Small", color: null };

/** Fills a workspace. A and B get the same keys, numbers and names, and "KEY…" boards of their own. */
async function fill(ctx: Ctx, of: "a" | "b"): Promise<void> {
  const r = refsOf(of);
  const { ws } = ctx;
  const gone = (batch: string) => ({ deletedAt: AT, deletedBy: "someone", deleteBatchId: batch });
  await ws.insert(schema.boards).values([
    { id: r.board, name: "Web", key: "WEB", position: 1000, nextTaskNumber: 10 },
    { id: r.other, name: `Secret ${of}`, key: r.key, position: 2000 },
    { id: r.trashedBoard, name: "Gone", key: `GON${of}`, ...gone(`board:${r.trashedBoard}`) },
  ]);
  await ws.insert(schema.retiredBoardKeys).values({ key: r.retiredKey, boardId: r.board });
  await ws.insert(schema.boardStages).values([
    { id: r.stage, boardId: r.board, name: "Todo", position: 1000 },
    { id: r.stage2, boardId: r.board, name: "Done", position: 2000 },
    { id: `stage3-${of}`, boardId: r.other, name: "Only", position: 1000 },
    { id: r.trashedStage, boardId: r.board, name: "Gone", ...gone(`stage:${r.trashedStage}`) },
  ]);
  await ws.insert(schema.labels).values({ id: r.label, boardId: r.board, name: "Bug", position: 1000 });
  await ws
    .insert(schema.boardProperties)
    .values({ id: r.property, boardId: r.board, name: "Size", type: "select", options: [OPTION] });
  await ws.insert(schema.tasks).values([
    {
      id: r.task,
      number: 1,
      boardId: r.board,
      stageId: r.stage,
      title: "One",
      position: 1000,
      dueDate: "2026-01-05",
      recurrence: "daily",
      assigneeId: r.user,
      createdByUserId: r.user,
      remindOffset: 0,
      remindedAt: AT,
    },
    { id: r.child, number: 2, boardId: r.board, title: "Child", parentTaskId: r.task, position: 1000 },
    {
      id: r.trashedTask,
      number: 3,
      boardId: r.board,
      stageId: r.stage,
      title: "Gone",
      ...gone(`task:${r.trashedTask}`),
    },
  ]);
  await ws.insert(schema.taskOldIdentifiers).values({ boardId: r.other, number: 7, taskId: r.task });
  await ws.insert(schema.taskLabels).values({ taskId: r.task, labelId: r.label });
  await ws
    .insert(schema.taskPropertyValues)
    .values({ taskId: r.task, propertyId: r.property, value: "small" });
  await ws.insert(schema.taskDependencies).values({ taskId: r.child, dependsOnId: r.task });
  await ws.insert(schema.taskComments).values({
    id: r.comment,
    taskId: r.task,
    body: `Secret question ${of}`,
    authorLabel: "token:agent",
    authorUserId: r.user,
    needsAnswer: true,
  });
  await ws.insert(schema.taskActivity).values({
    id: `activity-${of}`,
    taskId: r.task,
    boardId: r.board,
    action: "task.updated",
    actor: "token:agent",
    userId: r.user,
    details: { changes: { title: { from: "a", to: "b" } } },
    at: AT,
  });
  await ws.insert(schema.userBoardStars).values({ userId: r.user, boardId: r.other });
  await ws.insert(schema.idempotencyKeys).values({
    actor: "someone",
    key: r.idempotencyKey,
    kind: "board",
    rowId: r.board,
    requestHash: idempotency.idempotencyHash("board", {}),
  });
}

async function ctxFor(db: Db, of: "a" | "b" | "empty"): Promise<Ctx> {
  const timezone = of === "b" ? "Asia/Tokyo" : "UTC";
  await ensureTestWorkspace(db, { id: `ws-${of}`, slug: of });
  const userId = `user-${of}`;
  await db
    .insert(schema.users)
    .values({ id: userId, username: `person.${of}`, email: `${of}@example.com`, passwordHash: "x" });
  const ctx = createCtx({
    db,
    workspace: { id: `ws-${of}`, slug: of, timezone },
    actor: "someone",
    userId,
    role: "owner",
    now: () => NOW,
    tz: "UTC",
  });
  await ctx.ws
    .insert(schema.workspaceMembers)
    .values({ userId, role: "owner", agentSeenAt: AT, agentSeenSeq: 0 });
  if (of !== "empty") await fill(ctx, of);
  return ctx;
}

type Call = (ctx: Ctx, refs: Refs) => Promise<unknown>;
/** `own` is false for the few whose answer cannot differ, even for something of A. */
type Case = Call | { call: Call; own: false };
const caseOf = (item: Case): { call: Call; own: boolean } =>
  typeof item === "function" ? { call: item, own: true } : item;

/** Another connection, which sees what a transaction has locked. */
let otherConnection: Db;
const locked = async (table: PgTable, id: string) => {
  const rows = async (end: SQL) =>
    (await otherConnection.execute(sql`select 1 from ${table} where id = ${id} ${end}`)).rows.length;
  return (await rows(sql``)) > (await rows(sql`for update skip locked`));
};
const rowOf = async (ctx: Ctx, refs: Refs): Promise<shared.TaskRow> => {
  const [row] = await ctx.ws.select().from(schema.tasks).limit(1);
  if (!row) throw new Error("A has no task");
  return { ...row, id: refs.task, boardId: refs.board, assigneeId: null };
};

/** Calls with something from outside: an id, a key, a name. */
const WITH_REFS: Record<string, Case> = {
  "activity.countActivity": (ctx, r) => activity.countActivity(ctx, { taskId: r.task }),
  "activity.enrichActivityDetails": async (ctx, r) => [
    await activity.enrichActivityDetails(ctx, "task.updated", {
      changes: {
        stageId: { from: r.stage, to: null },
        boardId: { from: r.other, to: null },
        parentTaskId: { from: r.task, to: null },
        labels: { from: [r.label], to: [] },
        assigneeId: { from: r.user, to: null },
      },
      droppedLabelIds: [r.label],
    }),
    await activity.enrichActivityDetails(ctx, "task.mentioned", {
      sourceTaskId: r.task,
      commentId: r.comment,
    }),
    await activity.enrichActivityDetails(ctx, "task_comment.deleted", { commentId: r.comment }),
    await activity.enrichActivityDetails(ctx, "task.depends_on_set", { from: [r.task], to: [] }),
    await activity.enrichActivityDetails(ctx, "task.labels_set", { from: [r.label], to: [] }),
    await activity.enrichActivityDetails(ctx, "task.created", { assigneeId: r.user }),
  ],
  "activity.listActivity": async (ctx, r) => [
    await activity.listActivity(ctx, { taskId: r.task, limit: 5 }),
    await activity.listActivity(ctx, { boardId: r.board, limit: 5 }),
    await activity.listActivity(ctx, { boardId: r.key, limit: 5 }),
  ],
  "activity.logActivities": async (ctx, r) => {
    await activity.logActivities(ctx, [
      { action: "x", details: { changes: { stageId: { from: r.stage, to: null } } } },
    ]);
    const T = schema.taskActivity;
    return await ctx.ws.select({ details: T.details }).from(T).where(eq(T.action, "x"));
  },
  "activity.logActivity": async (ctx, r) => {
    await activity.logActivity(ctx, {
      action: "x",
      details: { changes: { boardId: { from: r.other, to: null } } },
    });
    const T = schema.taskActivity;
    return await ctx.ws.select({ details: T.details }).from(T).where(eq(T.action, "x"));
  },
  // Two saves in a row become one entry, unless the first is another workspace's.
  "activity.logNotesSaveActivity": {
    call: (ctx: Ctx, r: Refs) => activity.logNotesSaveActivity(ctx, r.task, r.board, "a", "b"),
    own: false,
  },
  "agentSeen.markerFromAccountCreation": {
    call: async (ctx: Ctx, r: Refs) => (await agentSeen.markerFromAccountCreation(ctx, r.user)).seq,
    own: false,
  },
  "agentSeen.storedAgentSeenCursor": (ctx, r) => agentSeen.storedAgentSeenCursor(ctx, r.user),
  "boards.archiveBoard": (ctx, r) => boards.archiveBoard(ctx, r.other, true),
  "boards.createBoard": async (ctx, r) => [
    await boards.createBoard(ctx, { name: "New", key: r.key }),
    await boards.createBoard(ctx, { name: "New", key: r.retiredKey }),
  ],
  "boards.deleteBoard": (ctx, r) => boards.deleteBoard(ctx, r.key),
  "boards.getBoard": async (ctx, r) => [
    await boards.getBoard(ctx, r.board),
    await boards.getBoard(ctx, r.key),
    await boards.getBoard(ctx, r.retiredKey),
  ],
  "boards.reorderBoards": (ctx, r) => boards.reorderBoards(ctx, [r.other, r.board]),
  "boards.requireActiveBoard": (ctx, r) => boards.requireActiveBoard(ctx, r.board),
  "boards.requireBoard": (ctx, r) => boards.requireBoard(ctx, r.board),
  "boards.resolveBoardId": async (ctx, r) => [
    await boards.resolveBoardId(ctx, r.board.toUpperCase()),
    await boards.resolveBoardId(ctx, r.key.toLowerCase()),
    await boards.resolveBoardId(ctx, r.trashedBoard),
  ],
  "boards.restoreBoard": (ctx, r) => boards.restoreBoard(ctx, r.trashedBoard),
  "boards.setDefaultBoard": (ctx, r) => boards.setDefaultBoard(ctx, r.other),
  "boards.starBoard": (ctx, r) => boards.starBoard(ctx, r.board, true),
  "boards.updateBoard": (ctx, r) => boards.updateBoard(ctx, r.board, { name: "Changed" }),
  "boards.writeDefaultBoard": (ctx, r) => boards.writeDefaultBoard(ctx, r.other),
  "idempotency.withIdempotency": (ctx, r) =>
    idempotency.withIdempotency(
      ctx,
      { key: r.idempotencyKey, kind: "board", request: {} },
      async () => ({ id: "made" }),
      async (_ctx, id) => ({ id }),
    ),
  "labels.createLabel": (ctx, r) => labels.createLabel(ctx, r.board, { name: "New" }),
  "labels.deleteLabel": (ctx, r) => labels.deleteLabel(ctx, r.label),
  "labels.listLabels": (ctx, r) => labels.listLabels(ctx, r.board),
  "labels.setTaskLabels": async (ctx, r) => labels.setTaskLabels(ctx, r.task, []),
  "labels.taskLabelIds": (ctx, r) => labels.taskLabelIds(ctx, r.task),
  "labels.updateLabel": (ctx, r) => labels.updateLabel(ctx, r.label, { name: "Changed" }),
  "labels.validateLabelIds": (ctx, r) => labels.validateLabelIds(ctx, "board-a", [r.label]),
  "locks.lockBoard": (ctx, r) => locks.lockBoard(ctx, r.board, "exclusive"),
  "locks.lockBoards": async (ctx, r) => {
    await locks.lockBoards(ctx, [r.board], "exclusive");
    return await locked(schema.boards, r.board);
  },
  "locks.lockFound": async (ctx, r) => [...(await locks.lockFound(ctx, async () => [r.task])).keys()],
  "locks.lockSubtree": (ctx, r) => locks.lockSubtree(ctx, r.task),
  "locks.lockTask": (ctx, r) => locks.lockTask(ctx, r.task),
  "locks.lockTasks": async (ctx, r) => [
    [...(await locks.lockTasks(ctx, [r.task], { boards: [r.other] })).keys()],
    await locked(schema.tasks, r.task),
    await locked(schema.boards, r.board),
    await locked(schema.boards, r.other),
  ],
  "memberRole.memberRole": async (ctx, r) => [
    await memberRole.memberRole(ctx, r.user),
    [...(await memberRole.memberRole(ctx, [r.user], { includeDisabled: true })).values()],
  ],
  "properties.applyTaskProperties": (ctx, r) =>
    properties.applyTaskProperties(ctx, "board-a", "task-a", { [r.property]: null }),
  "properties.copyTaskPropertyValues": async (ctx, r) => {
    await properties.copyTaskPropertyValues(ctx, r.task, "child-a");
    return await properties.taskPropertyValuesRaw(ctx, "child-a");
  },
  "properties.createProperty": (ctx, r) =>
    properties.createProperty(ctx, r.board, { name: "New", type: "text" }),
  "properties.deleteProperty": (ctx, r) => properties.deleteProperty(ctx, r.property),
  "properties.describeTaskPropertyChanges": (ctx, r) =>
    properties.describeTaskPropertyChanges(ctx, { [r.property]: "small" }, {}),
  "properties.getProperty": (ctx, r) => properties.getProperty(ctx, r.property),
  "properties.listProperties": (ctx, r) => properties.listProperties(ctx, r.board),
  "properties.migrateTaskPropertyValues": async (ctx, r) => [
    ...(await properties.migrateTaskPropertyValues(ctx, [r.task], r.other)),
  ],
  "properties.readableTaskProperties": (ctx, r) =>
    properties.readableTaskProperties(ctx, r.board, { [r.property]: "small" }),
  "properties.reorderProperties": (ctx, r) => properties.reorderProperties(ctx, "board-a", [r.property]),
  "properties.replaceTaskPropertyValues": async (ctx, r) => {
    await properties.replaceTaskPropertyValues(ctx, r.task, { [r.property]: "small" });
    return await properties.taskPropertyValuesRaw(ctx, r.task);
  },
  "properties.requireProperty": (ctx, r) => properties.requireProperty(ctx, r.property),
  "properties.taskPropertyValuesRaw": (ctx, r) => properties.taskPropertyValuesRaw(ctx, r.task),
  "properties.updateProperty": (ctx, r) => properties.updateProperty(ctx, r.property, { options: [] }),
  "recipients.questionRecipientSql": async (ctx, r) => {
    const user = sql`${r.user}::text`;
    const recipient = recipients.questionRecipientSql(ctx, { assigneeId: user, authorUserId: user });
    await ctx.ws.update(schema.workspaceMembers).set({ role: "member" });
    return (await ctx.db.execute(sql`select ${recipient} as id`)).rows;
  },
  "recipients.reminderRecipientSql": async (ctx, r) => {
    const user = sql`${r.user}::text`;
    const recipient = recipients.reminderRecipientSql(ctx, { assigneeId: user, createdByUserId: user });
    await ctx.ws.update(schema.workspaceMembers).set({ role: "member" });
    return (await ctx.db.execute(sql`select ${recipient} as id`)).rows;
  },
  "settings.updateSettings": (ctx, r) =>
    settings.updateSettings(ctx, { personal: { defaultBoardId: r.other } }),
  "shared.activeUserIds": async (ctx, r) => [...(await shared.activeUserIds(ctx, [r.user]))],
  "shared.activeUsers": async (ctx, r) => [...(await shared.activeUsers(ctx, [r.user])).values()],
  "shared.descendantProgress": async (ctx, r) => [...(await shared.descendantProgress(ctx, [r.task]))],
  "shared.loadReadContext": async (ctx, r) => {
    const found = await shared.loadReadContext(ctx, [await rowOf(ctx, r)]);
    return Object.values(found).map((part) => [...part]);
  },
  "shared.taskDto": async (ctx, r) => shared.taskDto(ctx, await rowOf(ctx, r)),
  "shared.tasksDto": async (ctx, r) => shared.tasksDto(ctx, [await rowOf(ctx, r)]),
  "stages.createStage": (ctx, r) => stages.createStage(ctx, r.board, { name: "New" }),
  "stages.deleteStage": async (ctx, r) => stages.deleteStage(ctx, r.stage),
  "stages.findStageByName": (ctx, r) => stages.findStageByName(ctx, r.board, "todo"),
  "stages.getStage": (ctx, r) => stages.getStage(ctx, r.stage),
  "stages.listStages": (ctx, r) => stages.listStages(ctx, r.board),
  "stages.reorderStages": (ctx, r) => stages.reorderStages(ctx, "board-a", [r.stage2, r.stage]),
  "stages.restoreStage": (ctx, r) => stages.restoreStage(ctx, r.trashedStage),
  "stages.updateStage": (ctx, r) => stages.updateStage(ctx, r.stage, { name: "Changed" }),
  "taskIdentifiers.allocateTaskNumber": (ctx, r) => taskIdentifiers.allocateTaskNumber(ctx, r.board),
  "taskIdentifiers.allocateTaskNumbers": (ctx, r) => taskIdentifiers.allocateTaskNumbers(ctx, r.board, 2),
  "taskIdentifiers.assertBoardKeyFree": async (ctx, r) => {
    await taskIdentifiers.assertBoardKeyFree(ctx, r.retiredKey);
    await taskIdentifiers.assertBoardKeyFree(ctx, r.key);
  },
  "taskIdentifiers.boardKeyTaken": (ctx, r) => taskIdentifiers.boardKeyTaken(ctx, r.key),
  "taskIdentifiers.boardKeysFor": async (ctx, r) => [...(await taskIdentifiers.boardKeysFor(ctx, [r.other]))],
  "taskIdentifiers.resolveBoardIdForKey": async (ctx, r) => [
    await taskIdentifiers.resolveBoardIdForKey(ctx, r.key),
    await taskIdentifiers.resolveBoardIdForKey(ctx, r.retiredKey),
  ],
  "taskIdentifiers.retireBoardKey": async (ctx, r) => {
    await taskIdentifiers.retireBoardKey(ctx, r.retiredKey, "other-a");
    return await taskIdentifiers.retiredBoardKeyOwner(ctx, r.retiredKey);
  },
  "taskIdentifiers.retiredBoardKeyOwner": (ctx, r) => taskIdentifiers.retiredBoardKeyOwner(ctx, r.retiredKey),
  "taskIdentifiers.uniqueBoardKey": (ctx, r) => taskIdentifiers.uniqueBoardKey(ctx, r.key),
  "taskRows.endPosition": (ctx, r) => taskRows.endPosition(ctx, eq(schema.tasks.boardId, r.board)),
  "taskRows.findTaskRowByIdentifier": async (ctx, r) => [
    await taskRows.findTaskRowByIdentifier(ctx, `${r.key}-7`),
    await taskRows.findTaskRowByIdentifier(ctx, `${r.retiredKey}-1`),
  ],
  "taskRows.getTaskRow": (ctx, r) => taskRows.getTaskRow(ctx, r.task),
  "taskRows.inSubtree": async (ctx, r) => [
    await taskRows.inSubtree(ctx, r.task, r.child),
    await taskRows.inSubtree(ctx, "task-a", r.child),
  ],
  "taskRows.lockSiblingRows": (ctx, r) =>
    taskRows.lockSiblingRows(ctx, { boardId: r.board, stageId: r.stage, parentTaskId: null }),
  "taskRows.occurrenceEditedSinceSpawn": (ctx, r) => taskRows.occurrenceEditedSinceSpawn(ctx, r.task),
  "taskRows.positionAfterRow": (ctx, r) =>
    taskRows.positionAfterRow(ctx, { boardId: r.board, stageId: r.stage, parentTaskId: null }, r.task),
  "taskRows.relativePosition": (ctx, r) =>
    taskRows.relativePosition(ctx, { boardId: r.board, stageId: r.stage, parentTaskId: null }, "new", r.task),
  "taskRows.requireTaskRow": (ctx, r) => taskRows.requireTaskRow(ctx, `${r.key}-7`),
  "taskRows.resolveTaskId": async (ctx, r) => [
    await taskRows.resolveTaskId(ctx, `${r.key}-7`),
    await taskRows.resolveTaskId(ctx, r.task.toUpperCase()),
    await taskRows.resolveTaskId(ctx, `${r.retiredKey}-3`, { includeTrashed: true }),
  ],
  "taskRows.siblingRows": (ctx, r) =>
    taskRows.siblingRows(ctx, { boardId: r.board, stageId: r.stage, parentTaskId: null }),
  "taskRows.subtreeRepeats": (ctx, r) => taskRows.subtreeRepeats(ctx, [r.task]),
  "taskRows.taskDescendantIds": (ctx, r) => taskRows.taskDescendantIds(ctx, [r.task]),
  "taskRows.taskNumberFree": (ctx, r) => taskRows.taskNumberFree(ctx, r.board, 1),
  "taskRows.updateTaskPositions": async (ctx, r) => {
    await taskRows.updateTaskPositions(ctx, [{ id: r.task, position: 777 }], AT);
    return (await ctx.db.execute(sql`select 1 from tasks where position = 777`)).rows;
  },
  "trash.restoreBatch": async (ctx, r) => trash.restoreBatch(ctx, `task:${r.trashedTask}`),
  "trash.softDelete": (ctx, r) => trash.softDelete(ctx, "task", r.task),
  "trash.trashedTaskIds": (ctx, r) => trash.trashedTaskIds(ctx, [`task:${r.trashedTask}`]),
};

/** Calls that take nothing from outside, and what they say in a workspace with nothing in it. */
const IN_EMPTY: Record<string, { call: (ctx: Ctx) => Promise<unknown>; expected: unknown }> = {
  "agentSeen.getAgentSeenCursor": { call: agentSeen.getAgentSeenCursor, expected: { at: AT, seq: 0 } },
  "agentSeen.storeAgentSeenCursor": {
    call: async (ctx) => {
      await agentSeen.storeAgentSeenCursor(ctx, { at: AT, seq: 9 });
      return await agentSeen.getAgentSeenCursor(ctx);
    },
    expected: { at: AT, seq: 9 },
  },
  "boardAccess.mayReadBoard": {
    call: async (ctx) =>
      await ctx.ws.select({ id: schema.boards.id }).from(schema.boards).where(boardAccess.mayReadBoard(ctx)),
    expected: [],
  },
  "boardAccess.onActiveBoard": {
    call: async (ctx) =>
      await ctx.ws
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(boardAccess.onActiveBoard(ctx, schema.tasks.boardId)),
    expected: [],
  },
  "boardDefaults.defaultBoardIdSql": {
    call: async (ctx) =>
      (await ctx.db.execute(sql`select ${boardDefaults.defaultBoardIdSql(ctx)} as id`)).rows,
    expected: [{ id: null }],
  },
  "boardDefaults.readDefaultBoardId": { call: boardDefaults.readDefaultBoardId, expected: null },
  "boards.ensureDefaultBoard": {
    call: async (ctx) => (await boards.ensureDefaultBoard(ctx)).name,
    expected: "Personal",
  },
  "boards.getDefaultBoardId": { call: boards.getDefaultBoardId, expected: null },
  "boards.listBoards": { call: (ctx) => boards.listBoards(ctx, { includeArchived: true }), expected: [] },
  "idempotency.purgeIdempotencyKeys": {
    call: (ctx) => idempotency.purgeIdempotencyKeys(ctx, -100_000),
    expected: 0,
  },
  "settings.getAgentSeenCursor": { call: settings.getAgentSeenCursor, expected: { at: AT, seq: 0 } },
  "settings.getSettings": {
    call: async (ctx) => {
      const { personal, shared } = await settings.getSettings(ctx);
      return [personal.defaultBoardId, personal.agentSeenAt, shared.timezone, shared.defaultStages.length];
    },
    expected: [null, AT, sharedSettings.defaultTimezone(), 3],
  },
  "settings.getSharedSettings": {
    call: async (ctx) => (await settings.getSharedSettings(ctx)).timezone,
    expected: sharedSettings.defaultTimezone(),
  },
  "settings.storeAgentSeenCursor": {
    call: async (ctx) => {
      await settings.storeAgentSeenCursor(ctx, { at: AT, seq: 9 });
      return await settings.getAgentSeenCursor(ctx);
    },
    expected: { at: AT, seq: 9 },
  },
  "shared.nextBoardPosition": { call: shared.nextBoardPosition, expected: 1000 },
  "sharedSettings.getSharedSettings": {
    call: async (ctx) => (await sharedSettings.getSharedSettings(ctx)).timezone,
    expected: sharedSettings.defaultTimezone(),
  },
  "trash.listTrash": { call: (ctx) => trash.listTrash(ctx), expected: { items: [], total: 0 } },
  "trash.purgeTrash": { call: (ctx) => trash.purgeTrash(ctx, 0), expected: 0 },
  "util.insertMany": {
    call: async (ctx) => {
      await util.insertMany(ctx, schema.taskBatches, [{ id: "batch", ops: [] }]);
      return (await ctx.ws.select().from(schema.taskBatches)).map((row) => row.workspaceId);
    },
    expected: ["ws-empty"],
  },
};

/**
 * Ids that Postgres does not check, so a row of A could name a thing of B. Whoever follows one must
 * find nothing.
 */
const LOOSE_IDS: Record<string, Call> = {
  "idempotency_keys.row_id": async (ctx, r) => {
    const request = { name: "Loose" };
    await ctx.ws.insert(schema.idempotencyKeys).values({
      actor: "someone",
      key: "loose",
      kind: "board",
      rowId: r.board,
      requestHash: idempotency.idempotencyHash("board", request),
    });
    return await idempotency.withIdempotency(
      ctx,
      { key: "loose", kind: "board", request },
      async () => ({ id: "made" }),
      boards.getBoard,
    );
  },
  "retired_board_keys.board_id": async (ctx, r) => {
    await ctx.ws.insert(schema.retiredBoardKeys).values({ key: "LOOSE", boardId: r.board });
    return [
      await boards.resolveBoardId(ctx, "LOOSE"),
      await taskRows.findTaskRowByIdentifier(ctx, "LOOSE-1"),
    ];
  },
  "task_activity.board_id": async (ctx, r) => {
    const row = { id: "loose", action: "board.updated", boardId: r.board, at: AT };
    await ctx.ws.insert(schema.taskActivity).values(row);
    return await activity.listActivity(ctx, { boardId: r.board, limit: 5 });
  },
  "task_activity.task_id": async (ctx, r) => {
    const row = { id: "loose", action: "task.updated", actor: "token:agent", taskId: r.task, at: AT };
    await ctx.ws.insert(schema.taskActivity).values(row);
    return [
      await activity.listActivity(ctx, { taskId: r.task, limit: 5 }),
      [...(await agentActivity.loadAgentChangedTaskIds(ctx))],
    ];
  },
  "task_old_identifiers.board_id": async (ctx, r) => {
    await ctx.ws.insert(schema.taskOldIdentifiers).values({ boardId: r.other, number: 99, taskId: "task-a" });
    return (await taskRows.findTaskRowByIdentifier(ctx, `${r.key}-99`))?.id;
  },
  // Restoring an old occurrence is refused while the task it led to is open.
  "tasks.next_task_id": async (ctx, r) => {
    const T = schema.tasks;
    await ctx.ws.update(T).set({ nextTaskId: r.child }).where(eq(T.id, "task-a"));
    const row = { id: "loose", action: "task.spawned", taskId: "gonetask-a", details: { from: "task-a" } };
    await ctx.ws.insert(schema.taskActivity).values(row);
    return await trash.restoreBatch(ctx, "task:gonetask-a");
  },
};
/** Followed only by services that round 2 converts; they get a case there. */
const LOOSE_IDS_LEFT = new Set(["task_batches.ops"]);

/** Name locks have no row to look at; the tests at the end show who waits for whom. */
const WAITING = new Set(["locks.lockBoardList", "locks.lockIdempotencyKey"]);

const TABLES = Object.values(schema as Record<string, unknown>)
  .filter((value): value is PgTable => is(value, PgTable))
  .filter((table) => table === schema.workspaces || "workspaceId" in getTableColumns(table));

/** Everything in a workspace, read without the guard. */
async function contentsOf(ctx: Ctx, workspaceId: string): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    const column = sql.identifier(table === schema.workspaces ? "id" : "workspace_id");
    const result = await ctx.db.execute(
      sql`select * from ${table} t where t.${column} = ${workspaceId} order by t::text`,
    );
    out[getTableName(table)] = result.rows;
  }
  return out;
}

/** An answer as text, without what differs between two calls anyway: refs, new ids and times. */
function plain(outcome: unknown): string {
  return JSON.stringify(outcome ?? null)
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "(new id)")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "(time)")
    .replace(/\b([a-z]+\d?)-(a|b|x)\b/gi, "$1-(ref)")
    .replace(/\b(key|old)[abx]\b/gi, "$1(ref)");
}

/** Runs a call, looks at B while its changes are still there, and undoes everything. */
async function answerOf(ctx: Ctx, call: () => Call, refs: Refs) {
  let answer: unknown;
  let contents: Record<string, unknown[]> = {};
  const undo = new Error("undo");
  await tx(ctx, async (outer) => {
    answer = await tx(outer, async (inner) => ({ value: await call()(inner, refs) })).catch(
      (err: { code?: string; message: string; constraint?: string }) => ({
        code: err.code,
        message: err.message,
      }),
    );
    contents = await contentsOf(outer, "ws-b");
    throw undo;
  }).catch((err) => {
    if (err !== undo) throw err;
  });
  return { answer: plain(answer), contents };
}

/** Runs `write` in a transaction that stays open, locks and all, until `finish`. */
async function keepOpen(ctx: Ctx, write: (ctx: Ctx) => Promise<unknown>) {
  let end = () => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  let done: Promise<void> = Promise.resolve();
  await new Promise<void>((written, failed) => {
    done = tx(ctx, async (ctx) => {
      await write(ctx);
      written();
      await ended;
    });
    done.catch(failed);
  });
  return {
    finish: async () => {
      end();
      await done;
    },
  };
}

async function world() {
  const { db, url } = await useTestDb();
  otherConnection = db;
  const a = await ctxFor(db, "a");
  const b = await ctxFor(db, "b");
  return { db, url, a, b, empty: await ctxFor(db, "empty") };
}

describe("two workspaces", () => {
  it("has a case for every exported function", () => {
    const functions = Object.entries(MODULES).flatMap(([module, exports]) =>
      Object.entries(exports)
        .filter(([, value]) => typeof value === "function")
        .map(([name]) => `${module}.${name}`),
    );
    const cases = [...PURE, ...Object.keys(WITH_REFS), ...Object.keys(IN_EMPTY), ...WAITING];
    expect(cases.sort()).toEqual(functions.sort());
  });

  it("answers for another workspace's things as if they did not exist, and leaves them alone", async () => {
    const { a, b } = await world();
    const before = await contentsOf(b, "ws-b");
    const wrong: string[] = [];
    for (const [name, item] of Object.entries(WITH_REFS)) {
      const { call, own } = caseOf(item);
      const foreign = await answerOf(a, () => call, refsOf("b"));
      const missing = await answerOf(a, () => call, refsOf("x"));
      const mine = await answerOf(a, () => call, refsOf("a"));
      if (foreign.answer !== missing.answer) {
        wrong.push(`${name} tells B's things from missing ones: ${foreign.answer} / ${missing.answer}`);
      }
      if (/secret|person\.b/i.test(foreign.answer))
        wrong.push(`${name} names something of B: ${foreign.answer}`);
      if (JSON.stringify(foreign.contents) !== JSON.stringify(before)) wrong.push(`${name} changes B`);
      // Without this a case that never uses its refs would pass.
      if (own && mine.answer === missing.answer) wrong.push(`${name} proves nothing: ${mine.answer}`);
    }
    expect(wrong).toEqual([]);
  });

  it("follows an unchecked id of another workspace nowhere", async () => {
    const loose = TABLES.flatMap((table) => {
      const { name, columns, foreignKeys } = getTableConfig(table);
      const checked = new Set(foreignKeys.flatMap((key) => key.reference().columns.map((item) => item.name)));
      return columns
        .map((column) => column.name)
        .filter((column) => /_id$|^ops$/.test(column) && !checked.has(column))
        .filter((column) => !["batch_id", "delete_batch_id"].includes(column))
        .map((column) => `${name}.${column}`);
    });
    expect([...Object.keys(LOOSE_IDS), ...LOOSE_IDS_LEFT].sort()).toEqual(loose.sort());

    const { a, b } = await world();
    const before = await contentsOf(b, "ws-b");
    for (const [name, call] of Object.entries(LOOSE_IDS)) {
      const foreign = await answerOf(a, () => call, refsOf("b"));
      expect(foreign.answer, name).toBe((await answerOf(a, () => call, refsOf("x"))).answer);
      expect(foreign.answer, name).not.toBe((await answerOf(a, () => call, refsOf("a"))).answer);
      expect(foreign.contents, name).toEqual(before);
    }
  });

  it("finds nothing in an empty workspace, and leaves the others alone", async () => {
    const { empty, a, b } = await world();
    const before = [await contentsOf(a, "ws-a"), await contentsOf(b, "ws-b")];
    for (const [name, { call, expected }] of Object.entries(IN_EMPTY)) {
      const undo = new Error("undo");
      await tx(empty, async (ctx) => {
        expect(await call(ctx), name).toEqual(expected);
        expect([await contentsOf(ctx, "ws-a"), await contentsOf(ctx, "ws-b")], name).toEqual(before);
        throw undo;
      }).catch((err) => {
        if (err !== undo) throw err;
      });
    }
  });

  it("gives the same key, number and name its own meaning in each", async () => {
    const { a, b } = await world();
    for (const [ctx, of] of [
      [a, "a"],
      [b, "b"],
    ] as const) {
      expect((await boards.getBoard(ctx, "web"))?.id).toBe(`board-${of}`);
      expect(await taskRows.resolveTaskId(ctx, "WEB-1")).toBe(`task-${of}`);
      expect((await stages.findStageByName(ctx, "WEB", "todo"))?.id).toBe(`stage-${of}`);
      expect((await labels.listLabels(ctx, "WEB")).map((label) => label.id)).toEqual([`label-${of}`]);
      expect(
        (await boards.listBoards(ctx)).map((board) => [board.id, board.openCount, board.starred]),
      ).toEqual([
        [`other-${of}`, 0, true],
        [`board-${of}`, 1, false],
      ]);
      expect((await trash.listTrash(ctx)).total).toBe(3);
    }
  });

  it("makes two items for the same Idempotency-Key in two workspaces", async () => {
    const { a, b } = await world();
    const create = (ctx: Ctx) =>
      idempotency.withIdempotency(
        ctx,
        { key: "same", kind: "board", request: { name: "New" } },
        (ctx) => boards.createBoard(ctx, { name: "New" }),
        async (ctx, id) => {
          const board = await boards.getBoard(ctx, id);
          return board && { ...board, stages: await stages.listStages(ctx, id) };
        },
      );
    const [first, second] = [await create(a), await create(b)];
    expect(second.id).not.toBe(first.id);
    expect((await create(a)).id).toBe(first.id);
    expect((await create(b)).id).toBe(second.id);
  });

  it("lets board lists and Idempotency-Keys of two workspaces change at the same time", async () => {
    const { a, b, url } = await world();
    const other = await openDb(url, { max: 2, skipMigrations: true, allowExitOnIdle: true });
    onTestFinished(() => closeDb(other));
    const inA = createCtx({ ...a, db: other });
    const inB = createCtx({ ...b, db: other });
    // Another waiter would be stuck behind the open transaction; it gives up quickly instead.
    const quick = (ctx: Ctx, lock: (ctx: Ctx) => Promise<void>) =>
      tx(ctx, async (ctx) => {
        await ctx.db.execute(sql`set local lock_timeout = 200`);
        await lock(ctx);
        return "free";
      }).catch((err: { cause?: { code?: string } }) => err.cause?.code);
    const list = locks.lockBoardList;
    const key = (ctx: Ctx) => locks.lockIdempotencyKey(ctx, "someone", "same");
    const heldLocks = await keepOpen(a, async (ctx) => {
      await list(ctx);
      await key(ctx);
    });
    for (const lock of [list, key]) {
      expect(await quick(inB, lock)).toBe("free");
      expect(await quick(inA, lock)).toBe("55P03");
    }
    await heldLocks.finish();

    // The whole change, not only the lock.
    const heldChange = await keepOpen(a, (ctx) => boards.createBoard(ctx, { name: "In A" }));
    expect((await boards.createBoard(inB, { name: "In B" })).name).toBe("In B");
    await heldChange.finish();
  });
});
