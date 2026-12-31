import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, type Db, openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ensureTestWorkspace, useTestDb } from "@taskboard/database/testing";
import { and, eq, getTableColumns, getTableName, is, type SQL, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import * as agentSeen from "./agentSeen";
import { accountsDb, type Ctx, createCtx, tx } from "./ctx";
import { fileLinkOf } from "./fileLinks";
import * as activity from "./services/activity";
import * as activityFeed from "./services/activityFeed";
import * as agentActivity from "./services/agentActivity";
import * as agentChanges from "./services/agentChanges";
import * as agentPrompt from "./services/agentPrompt";
import * as boardAccess from "./services/boardAccess";
import * as boardDefaults from "./services/boardDefaults";
import * as boards from "./services/boards";
import * as bulk from "./services/bulk";
import * as calendar from "./services/calendar";
import * as commentAccess from "./services/commentAccess";
import * as comments from "./services/comments";
import * as completion from "./services/completion";
import * as dependencies from "./services/dependencies";
import * as fileStore from "./services/fileStore";
import * as files from "./services/files";
import * as home from "./services/home";
import * as idempotency from "./services/idempotency";
import * as labels from "./services/labels";
import * as locks from "./services/locks";
import * as memberRole from "./services/memberRole";
import * as mentions from "./services/mentions";
import * as names from "./services/names";
import * as people from "./services/people";
import * as properties from "./services/properties";
import * as queries from "./services/queries";
import * as questions from "./services/questions";
import * as recipients from "./services/recipients";
import * as reminders from "./services/reminders";
import * as shared from "./services/shared";
import * as stages from "./services/stages";
import * as taskEdits from "./services/taskEdits";
import * as taskIdentifiers from "./services/taskIdentifiers";
import * as taskRows from "./services/taskRows";
import * as tasks from "./services/tasks";
import * as trash from "./services/trash";
import * as undo from "./services/undo";
import * as util from "./services/util";
import * as settings from "./settings";
import * as sharedSettings from "./sharedSettings";
import { storageKeyOf } from "./storage";
import { createTestFiles } from "./testing";

/**
 * Every statement that was sent while this file ran, to see at the end that no raw SQL was missed.
 * It watches the client class itself: a mocked module does nothing when another file in the same
 * worker has already loaded the real one.
 */
const seen = new Set<string>();
beforeAll(async () => {
  type Client = { query: (...args: unknown[]) => unknown; release: () => void };
  const { db } = await useTestDb();
  const client = await (db as Db & { $client: { connect: () => Promise<Client> } }).$client.connect();
  const shared = Object.getPrototypeOf(client) as Client;
  const send = shared.query;
  shared.query = function (this: Client, ...args) {
    const [first] = args as [string | { text?: string } | undefined];
    const text = typeof first === "string" ? first : first?.text;
    if (text) seen.add(text.replace(/\s+/g, " "));
    return send.apply(this, args);
  };
  client.release();
  return () => {
    shared.query = send;
  };
});

/**
 * Every function is called from workspace A with ids, keys and names of workspace B. It must
 * answer exactly as for something that does not exist, and change nothing in B. The functions come
 * from the modules' exports, so a new one fails here until it has a case.
 */

const MODULES = {
  activityFeed,
  agentActivity,
  agentChanges,
  agentPrompt,
  bulk,
  calendar,
  commentAccess,
  comments,
  completion,
  dependencies,
  files,
  fileStore,
  home,
  mentions,
  queries,
  questions,
  reminders,
  tasks,
  activity,
  agentSeen,
  boardAccess,
  boardDefaults,
  boards,
  idempotency,
  labels,
  locks,
  memberRole,
  names,
  people,
  properties,
  recipients,
  settings,
  shared,
  sharedSettings,
  stages,
  taskEdits,
  taskIdentifiers,
  taskRows,
  trash,
  undo,
  util,
};

/** Files with a context but no service: the start of the package, and helpers for tests and requests. */
const OUTSIDE = new Set(["index.ts", "testing.ts", "raceTesting.ts", "accountState.ts", "ownSettings.ts"]);

/** Functions that only work with what they are given and never reach the database. */
const PURE = new Set([
  "agentActivity.agentDisplayName",
  "agentActivity.isEffectiveAgentActivity",
  "questions.isHumanActor",
  "reminders.reminderStateAfterEdit",
  "reminders.reminderStateFor",
  "boards.firstStage",
  "files.toTaskFile",
  "idempotency.idempotencyHash",
  "properties.normalizePropertyValue",
  "properties.propertyChangesOf",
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
  tagsProperty: `tags-${of}`,
  task: `task-${of}`,
  child: `child-${of}`,
  trashedTask: `gonetask-${of}`,
  comment: `comment-${of}`,
  dismissedComment: `dismissed-${of}`,
  trashedComment: `gonecomment-${of}`,
  reply: `reply-${of}`,
  doneTask: `done-${of}`,
  dueTask: `due-${of}`,
  batch: `batch-${of}`,
  activity: `activity-${of}`,
  idempotencyKey: `idem-${of}`,
  file: `00000000-0000-4000-8000-00000000000${of === "x" ? "f" : of}`,
  attachment: `attachment-${of}`,
  trashedAttachment: `goneattachment-${of}`,
});
type Refs = ReturnType<typeof refsOf>;

const AT = "2026-01-02T03:04:05.000Z";
const NOW = new Date("2026-01-10T00:00:00.000Z");
const OPTION = { id: "small", name: "Small", color: null };

/**
 * Fills a workspace. A and B get the same keys, numbers and names, and "KEY…" boards of their own.
 * A twin has the very ids of A with everything else different: contents, order, which task is below
 * which, what waits for what and what is done. So one row of it that slips in changes an answer.
 */
async function fill(ctx: Ctx, of: "a" | "b", twin = false): Promise<void> {
  const r = refsOf(of);
  const { ws } = ctx;
  const named = (name: string) => (twin ? `Hidden ${name}` : name);
  const at = (position: number) => (twin ? 9000 - position : position);
  const gone = (batch: string) => ({ deletedAt: AT, deletedBy: "someone", deleteBatchId: batch });
  const mine = { createdByUserId: r.user, createdBy: "someone", createdAt: AT, updatedAt: AT };
  const onBoard = { boardId: r.board, stageId: r.stage, ...mine };
  await ws.insert(schema.boards).values([
    { id: r.board, name: named("Web"), key: "WEB", position: at(1000), nextTaskNumber: twin ? 77 : 10 },
    { id: r.other, name: named(`Secret ${of}`), key: r.key, position: at(2000) },
    { id: r.trashedBoard, name: named("Gone"), key: `GON${of}`, ...gone(`board:${r.trashedBoard}`) },
  ]);
  await ws.insert(schema.retiredBoardKeys).values({ key: r.retiredKey, boardId: r.board });
  await ws.insert(schema.boardStages).values([
    { id: r.stage, boardId: r.board, name: named("Todo"), position: at(1000) },
    { id: r.stage2, boardId: r.board, name: named("Done"), position: at(2000) },
    { id: `stage3-${of}`, boardId: r.other, name: named("Only"), position: at(1000) },
    { id: r.trashedStage, boardId: r.board, name: named("Gone"), ...gone(`stage:${r.trashedStage}`) },
  ]);
  await ws
    .insert(schema.labels)
    .values({ id: r.label, boardId: r.board, name: named("Bug"), position: 1000 });
  const option = { ...OPTION, name: named(OPTION.name) };
  const large = { id: "large", name: named("Large"), color: null };
  await ws.insert(schema.boardProperties).values([
    { id: r.property, boardId: r.board, name: named("Size"), type: "select", options: [option] },
    {
      id: r.tagsProperty,
      boardId: r.board,
      name: named("Tags"),
      type: "multi_select",
      options: [option, large],
    },
  ]);
  const task = {
    id: r.task,
    number: 1,
    title: named("One"),
    notes: named("Notes about needles"),
    priority: "high",
    position: at(1000),
    dueDate: twin ? "2026-02-05" : "2026-01-05",
    recurrence: twin ? null : "daily",
    assigneeId: r.user,
    assignedAt: AT,
    assignedBy: "someone",
    remindOffset: 0,
    remindedAt: AT,
    ...onBoard,
  };
  // In A the child is below the task and has nothing below it; in the twin it is the other way around.
  const child = {
    id: r.child,
    number: 2,
    title: named("Child"),
    position: at(1000),
    parentTaskId: twin ? null : r.task,
    stageId: twin ? r.stage2 : null,
  };
  const others = [
    { id: r.trashedTask, number: 3, title: named("Gone"), ...onBoard, ...gone(`task:${r.trashedTask}`) },
    {
      id: r.doneTask,
      number: 4,
      title: named("Finished"),
      status: twin ? "open" : "done",
      completedAt: twin ? null : NOW.toISOString(),
      position: at(2000),
      ...onBoard,
    },
    {
      id: r.dueTask,
      number: 5,
      title: named("Due"),
      dueAt: "2026-01-09T09:00:00.000Z",
      remindOffset: 0,
      position: at(3000),
      ...onBoard,
      parentTaskId: twin ? r.child : null,
      stageId: twin ? null : r.stage,
    },
  ];
  await ws.insert(schema.tasks).values([task]);
  await ws.insert(schema.tasks).values([{ ...child, boardId: r.board, ...mine }]);
  for (const item of others) await ws.insert(schema.tasks).values([item]);
  await ws.insert(schema.taskOldIdentifiers).values({ boardId: r.other, number: 7, taskId: r.task });
  await ws.insert(schema.taskLabels).values({ taskId: twin ? r.dueTask : r.task, labelId: r.label });
  await ws.insert(schema.taskPropertyValues).values([
    { taskId: r.task, propertyId: r.property, value: "small" },
    { taskId: r.task, propertyId: r.tagsProperty, value: ["small", "large"] },
  ]);
  await ws.insert(schema.taskDependencies).values([
    { taskId: r.child, dependsOnId: r.doneTask },
    { taskId: r.dueTask, dependsOnId: twin ? r.child : r.task },
  ]);
  const question = {
    taskId: r.task,
    body: named(`Secret question ${of}`),
    authorLabel: "token:agent",
    authorUserId: r.user,
    needsAnswer: true,
    createdAt: AT,
    updatedAt: AT,
  };
  await ws.insert(schema.taskComments).values([
    { ...question, id: r.comment },
    { ...question, id: r.dismissedComment, taskId: r.child, dismissedAt: AT },
    { ...question, id: r.trashedComment, ...gone(`comment:${r.trashedComment}`), deletedByUserId: r.user },
    {
      ...question,
      id: `reply-${of}`,
      taskId: r.dueTask,
      needsAnswer: false,
      authorLabel: "someone",
      createdAt: "2026-01-03T00:00:00.000Z",
    },
    { ...question, id: `answered-${of}`, taskId: r.dueTask, answeredAt: "2026-01-03T00:00:00.000Z" },
  ]);
  const mention = { targetTaskId: r.task, text: "WEB-1", actor: "someone", userId: r.user, createdAt: AT };
  await ws.insert(schema.taskMentions).values([
    { ...mention, id: `mention-${of}`, sourceTaskId: r.child },
    { ...mention, id: `mention2-${of}`, sourceTaskId: r.dueTask, sourceCommentId: `reply-${of}` },
  ]);
  await ws.insert(schema.files).values({
    id: r.file,
    status: "ready",
    storage: "local",
    name: named(`secret ${of}.txt`),
    size: twin ? 9 : 5,
    createdBy: "someone",
    createdByUserId: r.user,
    createdAt: AT,
  });
  const ref = { fileId: r.file, createdBy: "someone", createdByUserId: r.user, createdAt: AT };
  await ws.insert(schema.fileRefs).values([
    { ...ref, id: r.attachment, taskId: r.task, place: "task" },
    { ...ref, id: `noted-${of}`, taskId: twin ? r.doneTask : r.child, place: "notes" },
    { ...ref, id: `said-${of}`, taskId: r.dueTask, commentId: r.reply, place: "comment" },
    {
      ...ref,
      id: r.trashedAttachment,
      taskId: r.dueTask,
      place: "task",
      ...gone(`attachment:${r.trashedAttachment}`),
    },
  ]);
  await ws.insert(schema.taskActivity).values({
    id: r.activity,
    taskId: r.task,
    boardId: r.board,
    action: "task.updated",
    actor: "token:agent",
    userId: r.user,
    details: { changes: { title: { from: named("a"), to: named("b") } } },
    at: AT,
  });
  await ws.insert(schema.taskBatches).values({
    id: r.batch,
    actor: "someone",
    userId: r.user,
    ops: [{ taskId: r.task, field: "priority", from: twin ? "low" : "none", to: "high" }],
    createdAt: AT,
  });
  await ws.insert(schema.userBoardStars).values({ userId: r.user, boardId: twin ? r.board : r.other });
  await ws.insert(schema.idempotencyKeys).values({
    actor: "someone",
    key: r.idempotencyKey,
    kind: "board",
    rowId: twin ? r.other : r.board,
    requestHash: idempotency.idempotencyHash("board", {}),
    createdAt: AT,
  });
}

type World = "a" | "b" | "empty";

/** A workspace with a member, whom the context is for, and an owner. The twin of A has the same member. */
async function ctxFor(db: Db, of: World, { twin = false } = {}): Promise<Ctx> {
  await ensureTestWorkspace(db, { id: `ws-${of}`, slug: of });
  const userId = `user-${twin ? "a" : of}`;
  const owner = `manager-${of}`;
  for (const id of [userId, owner]) {
    await db
      .insert(schema.users)
      .values({ id, username: `person.${id}`, email: `${id}@example.com`, passwordHash: "x", createdAt: AT })
      .onConflictDoNothing();
  }
  const ctx = createCtx({
    db,
    workspace: { id: `ws-${of}`, slug: of, name: of, timezone: of === "b" ? "Asia/Tokyo" : "UTC" },
    actor: "someone",
    userId,
    role: "member",
    now: () => NOW,
    tz: "UTC",
  });
  const seen = { agentSeenAt: "2026-01-01T00:00:00.000Z", agentSeenSeq: twin ? 999 : 0 };
  await ctx.ws.insert(schema.workspaceMembers).values([
    { userId, role: twin ? "admin" : "member", ...seen },
    { userId: owner, role: "owner", ...seen },
  ]);
  if (of !== "empty") await fill(ctx, twin ? "a" : of, twin);
  return ctx;
}

type Call = (ctx: Ctx, refs: Refs) => Promise<unknown>;

/** What a call answers or how it fails; its changes are undone, so several fit in one case. */
async function settled(ctx: Ctx, call: (ctx: Ctx) => Promise<unknown>): Promise<unknown> {
  let answer: unknown;
  const undo = new Error("undo");
  try {
    await tx(ctx, async (ctx) => {
      answer = { value: await call(ctx) };
      throw undo;
    });
  } catch (err) {
    if (err !== undo) answer = failureOf(err);
  }
  return answer;
}
const failureOf = (err: unknown) => {
  const { code, message } = err as { code?: string; message: string };
  return { code, message };
};
/** Runs something as if no transaction were open, so that its events come at once. */
const outsideTx = AsyncLocalStorage.snapshot();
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

const taskChange = { before: [], after: [], added: [], removed: [], changed: true };

/** Makes "due-a" an untouched next occurrence of "task-a". */
async function markAsOccurrence(ctx: Ctx): Promise<void> {
  const details = { from: "task-a", copies: 0 };
  const spawn = { taskId: "due-a", boardId: "board-a", action: "task.spawned", details };
  await ctx.ws.insert(schema.taskActivity).values({ id: "spawn", ...spawn });
}

/** Calls with something from outside: an id, a key, a name. */
const WITH_REFS: Record<string, Case> = {
  "activityFeed.getActivityFeed": async (ctx, r) => [
    await activityFeed.getActivityFeed(ctx, { boardId: r.board }),
    await activityFeed.getActivityFeed(ctx, { boardId: r.retiredKey }),
  ],
  "agentActivity.openQuestionOnlyRoots": async (ctx, r) => {
    const row = {
      id: "x",
      taskId: r.task,
      boardId: null,
      action: "task_comment.created",
      actor: "token:agent",
    };
    const details = { commentId: r.comment };
    return [
      ...(await agentActivity.openQuestionOnlyRoots(ctx, [
        { ...row, userId: null, details, at: AT, rowId: 1 },
      ])),
    ];
  },
  "agentActivity.taskLineage": async (ctx, r) => [...(await agentActivity.taskLineage(ctx, [r.child]))],
  "agentChanges.markAgentChangesSeen": (ctx, r) =>
    agentChanges.markAgentChangesSeen(ctx, { eventId: r.activity }),
  "agentPrompt.buildAgentPrompt": (ctx, r) => agentPrompt.buildAgentPrompt(ctx, r.task),
  "bulk.bulkUpdateTasks": async (ctx, r) => {
    const all = [r.task, r.dueTask];
    const patches: bulk.BulkPatch[] = [
      { priority: "low" },
      { complete: true },
      { reopen: true },
      { delete: true },
      { addLabelIds: [r.label] },
      { stageId: r.stage2 },
      { boardId: r.other },
      { assigneeId: r.user },
      { addDependsOn: [r.doneTask] },
    ];
    const out: unknown[] = [];
    for (const patch of patches) {
      out.push(await settled(ctx, (ctx) => bulk.bulkUpdateTasks(ctx, all, patch)));
      // Tasks of A with somebody else's label, stage, board, person or task.
      out.push(await settled(ctx, (ctx) => bulk.bulkUpdateTasks(ctx, ["task-a"], patch)));
    }
    return out;
  },
  "undo.undoBatch": (ctx, r) => undo.undoBatch(ctx, r.batch),
  "calendar.moveTaskToDay": (ctx, r) => calendar.moveTaskToDay(ctx, r.dueTask, "2026-01-20"),
  // Both are given a comment of this workspace; whoever wrote it and is no longer here was a member.
  "commentAccess.canManageComment": {
    call: (ctx: Ctx, r: Refs) =>
      commentAccess.canManageComment(
        { ...ctx, userId: "manager-a" },
        { authorUserId: r.user, authorLabel: "someone" },
      ),
    own: false,
  },
  "commentAccess.restorableComments": {
    call: async (ctx: Ctx, r: Refs) => {
      const manager = { ...ctx, userId: "manager-a" };
      const comment = { authorUserId: r.user, authorLabel: "someone", deletedByUserId: null };
      return (await commentAccess.restorableComments(manager, [comment])).size;
    },
    own: false,
  },
  "comments.countComments": (ctx, r) => comments.countComments(ctx, r.task),
  "comments.createComment": async (ctx, r) => [
    await settled(ctx, (ctx) => comments.createComment(ctx, r.task, "Hello")),
    await comments.createComment(ctx, "task-a", `See @${r.key}-7`),
  ],
  "comments.deleteComment": (ctx, r) => comments.deleteComment(ctx, r.comment),
  "comments.dismissQuestion": (ctx, r) => comments.dismissQuestion(ctx, r.comment),
  "comments.getComment": (ctx, r) => comments.getComment(ctx, r.comment),
  "comments.listComments": (ctx, r) => comments.listComments(ctx, r.task),
  "comments.restoreComment": (ctx, r) => comments.restoreComment(ctx, r.trashedComment),
  "comments.undoDismissQuestion": (ctx, r) => comments.undoDismissQuestion(ctx, r.dismissedComment),
  "comments.updateComment": (ctx, r) => comments.updateComment(ctx, r.reply, "Changed"),
  "completion.completeTask": (ctx, r) => completion.completeTask(ctx, r.task),
  "completion.reopenQuestionsAnsweredByCompletion": async (ctx, r) => {
    const C = schema.taskComments;
    await ctx.ws.update(C).set({ answeredAt: AT }).where(eq(C.id, "comment-a"));
    await completion.reopenQuestionsAnsweredByCompletion(ctx, [{ id: r.task, completedAt: AT }]);
    return await comments.getComment(ctx, "comment-a");
  },
  "completion.spawnedByLastCompletion": async (ctx, r) => {
    await markAsOccurrence(ctx);
    return await completion.spawnedByLastCompletion(ctx, "task-a", r.dueTask);
  },
  "completion.removeOccurrence": async (ctx, r) => {
    await markAsOccurrence(ctx);
    return [
      await completion.removeOccurrence(ctx, r.dueTask),
      (await ctx.ws.select().from(schema.tasks)).length,
    ];
  },
  "completion.reopenTask": async (ctx, r) => [
    await settled(ctx, (ctx) => completion.reopenTask(ctx, r.doneTask)),
    await settled(ctx, (ctx) => completion.reopenTask(ctx, "done-a", [r.task])),
  ],
  "dependencies.dependencyIds": (ctx, r) => dependencies.dependencyIds(ctx, r.child),
  "dependencies.dependencyOwnerIdsTouching": async (ctx, r) =>
    (await dependencies.dependencyOwnerIdsTouching(ctx, [r.task])).sort(),
  "dependencies.emitDependencyNeighborUpdates": async (ctx, r) => {
    const events: string[] = [];
    const quiet = { ...ctx, onChange: (event: { id: string }) => events.push(event.id) };
    await outsideTx(() => dependencies.emitDependencyNeighborUpdates(quiet, [r.task]));
    return events.sort();
  },
  "dependencies.planDependencyChange": async (ctx, r) => [
    await settled(ctx, async (ctx) =>
      dependencies.planDependencyChange(ctx, await rowOf(ctx, r), { dependsOn: [] }),
    ),
    await settled(ctx, async (ctx) =>
      dependencies.planDependencyChange(ctx, await rowOf(ctx, refsOf("a")), { addDependsOn: [r.doneTask] }),
    ),
  ],
  "dependencies.pruneRestoredDependencyCycles": async (ctx, r) => {
    const D = schema.taskDependencies;
    await ctx.ws.insert(D).values({ taskId: "task-a", dependsOnId: "due-a" }).onConflictDoNothing();
    await dependencies.pruneRestoredDependencyCycles(ctx, [r.task]);
    return await ctx.ws
      .select({ from: D.taskId, to: D.dependsOnId })
      .from(D)
      .orderBy(D.taskId, D.dependsOnId);
  },
  "dependencies.removeCrossBoardDependencies": async (ctx, r) => {
    const T = schema.tasks;
    const elsewhere = { boardId: "other-a", stageId: "stage3-a", number: 50 };
    await ctx.ws.update(T).set(elsewhere).where(eq(T.id, "due-a"));
    return await dependencies.removeCrossBoardDependencies(ctx, [r.dueTask]);
  },
  "dependencies.writeDependencyChange": async (ctx, r) => {
    const change = { ...taskChange, after: [r.doneTask], added: [r.doneTask] };
    await dependencies.writeDependencyChange(ctx, await rowOf(ctx, refsOf("a")), change);
    return await dependencies.dependencyIds(ctx, "task-a");
  },
  "files.announceFile": async (ctx, r) => {
    const heard: string[] = [];
    const quiet = { ...ctx, onChange: (event: { id: string }) => heard.push(event.id) };
    return [await outsideTx(() => files.announceFile(quiet, r.file)), heard.sort()];
  },
  "files.attachFile": async (ctx, r) => [
    await settled(ctx, (ctx) => files.attachFile(ctx, "done-a", r.file)),
    await settled(ctx, (ctx) => files.attachFile(ctx, r.doneTask, refsOf("a").file)),
  ],
  "files.attachInTx": (ctx, r) => files.attachInTx(ctx, { id: "done-a", boardId: "board-a" }, r.file),
  "files.attachmentOf": (ctx, r) => files.attachmentOf(ctx, r.file, r.task),
  "files.copyTaskFiles": async (ctx, r) => {
    await files.copyTaskFiles(ctx, new Map([[r.task, "done-a"]]));
    return [...(await files.loadTaskFiles(ctx, ["done-a"]))];
  },
  "files.loadCommentFiles": async (ctx, r) => [...(await files.loadCommentFiles(ctx, [r.reply]))],
  "files.loadTaskFiles": async (ctx, r) => [...(await files.loadTaskFiles(ctx, [r.task, r.child]))],
  "files.removeAttachment": (ctx, r) => files.removeAttachment(ctx, r.attachment),
  "files.restoreAttachment": (ctx, r) => files.restoreAttachment(ctx, r.trashedAttachment),
  "files.syncFileRefs": async (ctx, r) => {
    await files.syncFileRefs(ctx, "done-a", null, `See [it](${fileLinkOf(r.file)})`);
    return [...(await files.loadTaskFiles(ctx, ["done-a"]))];
  },
  "fileStore.FileStore": async (ctx, r) => {
    const { store, storage, upload } = createTestFiles({ workspaceBytes: 14 });
    const row = await store.find(ctx, r.file);
    // The file of the workspace takes 5 bytes of its room; one of another workspace takes none.
    const uploads = [
      await settled(ctx, (ctx) => upload(ctx, r.task, { attach: false })),
      await settled(ctx, (ctx) => upload(ctx, "task-a", { text: "123456789" })),
      await settled(ctx, (ctx) => upload(ctx, "task-a", { text: "1234567890" })),
    ];
    await ctx.ws.delete(schema.fileRefs);
    await ctx.ws.update(schema.files).set({ deleteAfter: AT });
    const left = async () => (await ctx.ws.select().from(schema.files)).length;
    // In the storage are two files with these ids, one of each workspace.
    for (const [of, text] of [
      ["a", "Mine"],
      ["b", "Secret b"],
    ] as const) {
      storage.files.set(storageKeyOf(`ws-${of}`, r.file), new TextEncoder().encode(text));
    }
    const read = row && (await store.readText(row, { offset: 1, maxBytes: 3 }));
    const kept = storage.files.size;
    await store.cleanUpArchived(ctx);
    const cleaned = await store.cleanUp(ctx);
    return [row?.name, uploads, read, kept, cleaned, await left(), storage.files.size];
  },
  "mentions.copyTaskMentions": async (ctx, r) => {
    await mentions.copyTaskMentions(ctx, r.child, "done-a", null, null, AT);
    return [...(await mentions.loadTaskMentions(ctx, ["done-a"]))];
  },
  "mentions.countMentionedIn": (ctx, r) => mentions.countMentionedIn(ctx, r.task),
  "mentions.listMentionedIn": (ctx, r) => mentions.listMentionedIn(ctx, r.task),
  "mentions.loadCommentMentions": async (ctx, r) => [...(await mentions.loadCommentMentions(ctx, [r.reply]))],
  "mentions.loadTaskMentions": async (ctx, r) => [...(await mentions.loadTaskMentions(ctx, [r.child]))],
  "mentions.syncMentions": async (ctx, r) => {
    await mentions.syncMentions(ctx, "done-a", null, `@${r.key}-7 and @${r.retiredKey}-1 and @WEB-2`);
    return [...(await mentions.loadTaskMentions(ctx, ["done-a"]))];
  },
  "queries.assigneeFilterSql": async (ctx, r) =>
    await ctx.ws
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(queries.assigneeFilterSql(ctx, r.user)),
  "queries.boardCards": async (ctx, r) => [
    await settled(ctx, (ctx) => queries.boardCards(ctx, r.board)),
    await settled(ctx, (ctx) => queries.boardCards(ctx, r.key)),
    await settled(ctx, (ctx) => queries.boardCards(ctx, "board-a", { sortByProperty: r.property })),
  ],
  "queries.listTasks": async (ctx, r) => {
    const filters: queries.TaskFilters[] = [
      { boardId: r.board },
      { boardId: r.key },
      { stageId: r.stage },
      { labelId: r.label },
      { parentTaskId: r.task },
      { assigneeId: r.user },
      { property: r.property, propertyOp: "is_not_empty" },
      { boardId: "board-a", property: r.property, propertyValue: "small" },
      { boardId: "board-a", property: r.tagsProperty, propertyValue: "large" },
      { q: `${r.retiredKey}-1` },
      { q: r.task },
      { boardId: r.board, needsYou: true },
      { boardId: r.board, waiting: true },
    ];
    const out: unknown[] = [];
    for (const filter of filters) out.push(await settled(ctx, (ctx) => queries.listTasks(ctx, filter)));
    const agent = { ...ctx, actor: "token:agent" };
    out.push(await outsideTx(() => queries.listTasks(agent, { boardId: r.board, answered: true })));
    return out;
  },
  "queries.taskQueryWhere": async (ctx, r) =>
    await ctx.ws
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(and(...(await queries.taskQueryWhere(ctx, { labelId: [r.label] })))),
  "questions.agentQuestionDigests": async (ctx, r) => [
    ...(await questions.agentQuestionDigests(ctx, [r.task, r.dueTask], "token:agent", "user-a")),
  ],
  "questions.answerOpenQuestions": (ctx, r) => questions.answerOpenQuestions(ctx, r.task, AT),
  "questions.answeredQuestionSql": async (ctx, r) => {
    const agent = { ...ctx, actor: "token:agent" };
    const answered = questions.answeredQuestionSql(agent, sql`${r.dueTask}::text`);
    return (await accountsDb(ctx).execute(sql`select ${answered} as answered`)).rows;
  },
  "questions.closeQuestionsAnsweredBy": (ctx, r) =>
    questions
      .closeQuestionsAnsweredBy(ctx, {
        id: r.reply,
        taskId: r.task,
        createdAt: "2026-01-03T00:00:00.000Z",
        authorLabel: "someone",
        authorUserId: r.user,
        needsAnswer: false,
      })
      .then(async (changed) => [changed, await questions.listOpenQuestions(ctx, [r.task])]),
  "questions.hasOpenQuestionSql": async (ctx, r) => {
    const open = questions.hasOpenQuestionSql(ctx, sql`${r.task}::text`, "user-a");
    return (await accountsDb(ctx).execute(sql`select ${open} as open`)).rows;
  },
  "questions.listOpenQuestions": (ctx, r) => questions.listOpenQuestions(ctx, [r.task]),
  "questions.openQuestionTaskIds": async (ctx, r) => [
    ...(await questions.openQuestionTaskIds(ctx, [r.task])),
  ],
  "questions.reopenQuestionsAnsweredBy": async (ctx, r) => {
    const C = schema.taskComments;
    await ctx.ws.update(C).set({ deletedAt: AT }).where(eq(C.id, "reply-a"));
    const reply = { createdAt: "2026-01-03T00:00:00.000Z", authorLabel: "someone", authorUserId: r.user };
    const changed = await questions.reopenQuestionsAnsweredBy(ctx, { taskId: r.dueTask, ...reply });
    return [changed, await comments.listComments(ctx, "due-a")];
  },
  "reminders.confirmReminders": (ctx, r) => reminders.confirmReminders(ctx, [r.task]),
  "tasks.boardMoveReach": async (ctx, r) => (await tasks.boardMoveReach(ctx, [r.task])).sort(),
  "tasks.createTask": async (ctx, r) => {
    const inputs: tasks.NewTask[] = [
      { boardId: r.board },
      { boardId: r.key },
      { boardId: "board-a", stageId: r.stage },
      { parentTaskId: r.task },
      { boardId: "board-a", assigneeId: r.user },
      { boardId: "board-a", labelIds: [r.label] },
      { boardId: "board-a", properties: { [r.property]: "small" } },
      { boardId: "board-a", dependsOn: [r.task] },
      { boardId: "board-a", notes: `See @${r.key}-7` },
    ];
    const out: unknown[] = [];
    for (const input of inputs) {
      out.push(await settled(ctx, (ctx) => tasks.createTask(ctx, { title: "New", ...input })));
    }
    return out;
  },
  "tasks.deleteTask": (ctx, r) => tasks.deleteTask(ctx, r.task),
  "tasks.duplicateTask": (ctx, r) => tasks.duplicateTask(ctx, r.task),
  "tasks.findTaskByIdentifier": (ctx, r) => tasks.findTaskByIdentifier(ctx, `${r.key}-7`),
  "tasks.getTask": async (ctx, r) => [
    await tasks.getTask(ctx, r.task),
    await tasks.getTask(ctx, r.trashedTask, { includeTrashed: true }),
  ],
  "tasks.listSubtasks": (ctx, r) => tasks.listSubtasks(ctx, r.task),
  "tasks.markAssignmentsSeen": (ctx, r) => tasks.markAssignmentsSeen(ctx, [r.task]),
  "tasks.moveTask": async (ctx, r) => {
    const moves: tasks.TaskMove[] = [
      { boardId: r.other },
      { stageId: r.stage2 },
      { parentTaskId: r.doneTask },
      { afterId: r.dueTask },
    ];
    const out = [await settled(ctx, (ctx) => tasks.moveTask(ctx, r.task, { stageId: "stage2-a" }))];
    for (const move of moves) out.push(await settled(ctx, (ctx) => tasks.moveTask(ctx, "task-a", move)));
    return out;
  },
  "tasks.reorderTasks": async (ctx, r) => [
    await settled(ctx, (ctx) => tasks.reorderTasks(ctx, [r.dueTask, r.task])),
    await queries.boardCards(ctx, "board-a"),
  ],
  "tasks.restoreTask": async (ctx, r) => [
    await settled(ctx, (ctx) => tasks.restoreTask(ctx, r.trashedTask)),
    // Its stage is gone meanwhile, so it goes to the first one.
    await settled(ctx, async (ctx) => {
      const T = schema.tasks;
      await ctx.ws.update(T).set({ stageId: "gonestage-a" }).where(eq(T.id, r.trashedTask));
      return [await tasks.restoreTask(ctx, r.trashedTask), await tasks.getTask(ctx, r.trashedTask)];
    }),
  ],
  "tasks.taskBreadcrumb": (ctx, r) => tasks.taskBreadcrumb(ctx, r.child),
  "tasks.taskTree": (ctx, r) => tasks.taskTree(ctx, r.task),
  "tasks.updateTask": async (ctx, r) => {
    const patches: tasks.TaskPatch[] = [
      { assigneeId: r.user },
      { properties: { [r.property]: null } },
      { addLabelIds: [r.label], removeLabelIds: [r.label] },
      { addDependsOn: [r.doneTask] },
      { notes: `See @${r.key}-7` },
    ];
    const out = [await settled(ctx, (ctx) => tasks.updateTask(ctx, r.task, { title: "Changed" }))];
    out.push(
      await settled(ctx, async (ctx) => {
        await tasks.updateTask(ctx, r.task, { assigneeId: null });
        const back = { assigneeId: r.user, undo: { assigneeId: null } };
        return (await tasks.updateTask(ctx, r.task, back)).assignee;
      }),
    );
    for (const patch of patches)
      out.push(await settled(ctx, (ctx) => tasks.updateTask(ctx, "task-a", patch)));
    return out;
  },
  "tasks.updateTaskInTx": (ctx, r) => tasks.updateTaskInTx(ctx, r.task, { title: "Changed" }),
  "tasks.validateAssignee": (ctx, r) => tasks.validateAssignee(ctx, r.user),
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
  "locks.lockForRemoval": async (ctx, r) => {
    await locks.lockForRemoval(ctx, [r.task]);
    return await locked(schema.tasks, r.task);
  },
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
  "properties.reorderProperties": (ctx, r) =>
    properties.reorderProperties(ctx, "board-a", [r.tagsProperty, r.property]),
  "properties.replaceTaskPropertyValues": async (ctx, r) => {
    await properties.replaceTaskPropertyValues(ctx, r.task, { [r.property]: "small" });
    return await properties.taskPropertyValuesRaw(ctx, r.task);
  },
  "properties.requireProperty": (ctx, r) => properties.requireProperty(ctx, r.property),
  "properties.taskPropertyValuesRaw": (ctx, r) => properties.taskPropertyValuesRaw(ctx, r.task),
  "properties.updateProperty": async (ctx, r) => [
    await settled(ctx, (ctx) => properties.updateProperty(ctx, r.property, { options: [] })),
    // Tasks keep the options that are left.
    await settled(ctx, async (ctx) => [
      await properties.updateProperty(ctx, r.tagsProperty, { options: [OPTION] }),
      await properties.taskPropertyValuesRaw(ctx, r.task),
    ]),
  ],
  "recipients.questionRecipientSql": async (ctx, r) => {
    const user = sql`${r.user}::text`;
    const recipient = recipients.questionRecipientSql(ctx, { assigneeId: user, authorUserId: user });
    await ctx.ws.update(schema.workspaceMembers).set({ role: "member" });
    return (await accountsDb(ctx).execute(sql`select ${recipient} as id`)).rows;
  },
  "recipients.reminderRecipientSql": async (ctx, r) => {
    const user = sql`${r.user}::text`;
    const recipient = recipients.reminderRecipientSql(ctx, { assigneeId: user, createdByUserId: user });
    await ctx.ws.update(schema.workspaceMembers).set({ role: "member" });
    return (await accountsDb(ctx).execute(sql`select ${recipient} as id`)).rows;
  },
  "settings.updateSettings": (ctx, r) =>
    settings.updateSettings(ctx, { personal: { defaultBoardId: r.other } }),
  "taskEdits.updateTaskRows": async (ctx, r) => {
    await taskEdits.updateTaskRows(ctx, new Map([[r.task, { title: "Changed" }]]));
    const rows = await ctx.ws.select().from(schema.tasks).where(eq(schema.tasks.id, r.task));
    return rows.map(({ title }) => title);
  },
  "taskEdits.TaskEdits": async (ctx, r) => {
    const edits = new taskEdits.TaskEdits(ctx, AT);
    await edits.loadWithParents([r.child, r.task]);
    if (edits.row(r.task)) edits.change(r.task, { priority: "high" });
    edits.changeDependencies(r.task, { added: [], removed: [r.doneTask, r.dueTask] });
    edits.reopenQuestions(r.task, AT);
    await edits.write();
    return [...edits.loaded().values()].flatMap((row) => (row ? [row.id, row.title, row.priority] : []));
  },
  "names.namesOf": async (ctx, r) => [...(await names.namesOf(ctx, [r.user])).values()],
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
  "stages.stageNamesOf": async (ctx, r) => [...(await stages.stageNamesOf(ctx, [r.board, r.other]))],
  "properties.propertiesOf": async (ctx, r) => [...(await properties.propertiesOf(ctx, [r.board])).values()],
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
  "taskIdentifiers.withBoardKeys": (ctx, r) => taskIdentifiers.withBoardKeys(ctx, [{ boardId: r.other }]),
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
  "taskRows.occurrenceEditedSinceSpawn": async (ctx, r) => {
    await markAsOccurrence(ctx);
    return await taskRows.occurrenceEditedSinceSpawn(ctx, r.dueTask);
  },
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
    return (await accountsDb(ctx).execute(sql`select 1 from tasks where position = 777`)).rows;
  },
  "trash.deleteTasksForGood": async (ctx, r) => {
    await trash.deleteTasksForGood(ctx, [r.task]);
    return (await ctx.ws.select().from(schema.tasks)).map((row) => row.id).sort();
  },
  "trash.restoreBatch": async (ctx, r) => trash.restoreBatch(ctx, `task:${r.trashedTask}`),
  "trash.softDelete": (ctx, r) => trash.softDelete(ctx, "task", r.task),
  "trash.trashedTaskIds": (ctx, r) => trash.trashedTaskIds(ctx, [`task:${r.trashedTask}`]),
};

const NO_COUNTS = { overdue: 0, today: 0, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 0 };
const SEEN = { at: "2026-01-01T00:00:00.000Z", seq: 0 };

/** Calls that take nothing from outside, and what they say in a workspace with nothing in it. */
const IN_EMPTY: Record<string, { call: (ctx: Ctx) => Promise<unknown>; expected: unknown }> = {
  "activityFeed.activityUnseenCounts": {
    call: activityFeed.activityUnseenCounts,
    expected: { count: 0, agentChanges: 0, questions: 0, reminders: 0, assignments: 0 },
  },
  "agentActivity.listUnseenAgentActivity": { call: agentActivity.listUnseenAgentActivity, expected: [] },
  "agentActivity.listUnseenAgentActivityWithLineage": {
    call: async (ctx) => (await agentActivity.listUnseenAgentActivityWithLineage(ctx)).rows,
    expected: [],
  },
  "agentActivity.loadAgentChangedTaskIds": {
    call: async (ctx) => [...(await agentActivity.loadAgentChangedTaskIds(ctx))],
    expected: [],
  },
  "agentActivity.resolveAgentSeenMarker": { call: agentActivity.resolveAgentSeenMarker, expected: SEEN },
  "agentChanges.getAgentChanges": {
    call: agentChanges.getAgentChanges,
    expected: { entries: [], total: 0, latestEventId: null, seenAt: SEEN.at },
  },
  "calendar.calendarTasks": {
    call: (ctx) => calendar.calendarTasks(ctx, "2026-01-01", "2026-02-20"),
    expected: [],
  },
  "home.homeTaskGroups": {
    call: async (ctx) => {
      const { counts, ...groups } = await home.homeTaskGroups(ctx);
      return [counts, ...Object.values(groups).filter((group) => group.length)];
    },
    expected: [NO_COUNTS],
  },
  "people.listPeople": {
    call: people.listPeople,
    expected: (["manager", "user"] as const).map((of) => ({
      id: `${of}-empty`,
      username: `person.${of}-empty`,
      disabled: false,
      former: false,
      role: of === "user" ? "member" : "owner",
      openTasks: 0,
    })),
  },
  "queries.openTaskCountsByAssignee": {
    call: async (ctx) => [...(await queries.openTaskCountsByAssignee(ctx))],
    expected: [],
  },
  "questions.newestOpenQuestionsByTask": { call: questions.newestOpenQuestionsByTask, expected: [] },
  "questions.openQuestionWhere": {
    call: async (ctx) =>
      await ctx.ws
        .select({ id: schema.taskComments.id })
        .from(schema.taskComments)
        .where(questions.openQuestionWhere(ctx)),
    expected: [],
  },
  "reminders.fireDueReminders": { call: (ctx) => reminders.fireDueReminders(ctx, NOW), expected: [] },
  "agentSeen.getAgentSeenCursor": { call: agentSeen.getAgentSeenCursor, expected: SEEN },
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
  "boardAccess.onReadableBoard": {
    call: async (ctx) =>
      await ctx.ws
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(boardAccess.onReadableBoard(ctx, schema.tasks.boardId)),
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
      (await accountsDb(ctx).execute(sql`select ${boardDefaults.defaultBoardIdSql(ctx)} as id`)).rows,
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
  "settings.getAgentSeenCursor": { call: settings.getAgentSeenCursor, expected: SEEN },
  "settings.getSettings": {
    call: async (ctx) => {
      const { personal, shared } = await settings.getSettings(ctx);
      return [personal.defaultBoardId, personal.agentSeenAt, shared.timezone, shared.defaultStages.length];
    },
    expected: [null, SEEN.at, sharedSettings.defaultTimezone(), 3],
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
  "task_batches.ops": async (ctx, r) => {
    const op = (taskId: string, field: string, from: unknown, to: unknown) => ({ taskId, field, from, to });
    const batches = [
      [op(r.task, "priority", "none", "high")],
      [op(r.task, "title", "Before", "One")],
      [op("task-a", "stageId", r.stage2, "stage-a")],
      [op("task-a", "boardId", r.other, "board-a")],
      [op("task-a", "labels", [r.label], ["label-a"])],
      [op("task-a", "__properties", { [r.property]: "small" }, { "property-a": "small" })],
      [op("task-a", "dependsOn", [r.doneTask], [])],
      [op("task-a", "assigneeId", r.user, "user-a")],
      [op("task-a", "__spawned", null, r.dueTask)],
      [op(r.trashedTask, "__trash_batch", null, `task:${r.trashedTask}`)],
      [op(r.trashedStage, "__stage_restore", AT, `stage:${r.trashedStage}`)],
      [
        op(
          r.task,
          "__stage_delete_move",
          { stageId: r.stage2, boardId: r.board, position: 1 },
          { stageId: r.stage, position: 1000 },
        ),
      ],
      [op("task-a", "parentTaskId", r.doneTask, null)],
    ];
    const out: unknown[] = [];
    for (const ops of batches) {
      out.push(
        ops[0]?.field,
        await settled(ctx, async (ctx) => {
          await ctx.ws.insert(schema.taskBatches).values({ id: "loose", ops });
          return [await undo.undoBatch(ctx, "loose"), await tasks.getTask(ctx, "task-a")];
        }),
      );
    }
    return out;
  },
  "tasks.next_task_id": async (ctx, r) => {
    const T = schema.tasks;
    await ctx.ws.update(T).set({ nextTaskId: r.child }).where(eq(T.id, "task-a"));
    const row = { id: "loose", action: "task.spawned", taskId: "gonetask-a", details: { from: "task-a" } };
    await ctx.ws.insert(schema.taskActivity).values(row);
    return await trash.restoreBatch(ctx, "task:gonetask-a");
  },
};
/** Name locks have no row to look at; the tests at the end show who waits for whom. */
const WAITING = new Set(["locks.lockBoardList", "locks.lockFileStorage", "locks.lockIdempotencyKey"]);

const TABLES = Object.values(schema as Record<string, unknown>)
  .filter((value): value is PgTable => is(value, PgTable))
  .filter((table) => table === schema.workspaces || "workspaceId" in getTableColumns(table));

/** Everything in a workspace, read without the guard, in one query. */
async function contentsOf(ctx: Ctx, workspaceId: string): Promise<Record<string, unknown[]>> {
  const parts = TABLES.map((table) => {
    const column = sql.identifier(table === schema.workspaces ? "id" : "workspace_id");
    return sql`select ${getTableName(table)}::text as name,
      (select json_agg(t order by t::text) from ${table} t where t.${column} = ${workspaceId}) as rows`;
  });
  const result = await accountsDb(ctx).execute<{ name: string; rows: unknown[] | null }>(
    sql.join(parts, sql` union all `),
  );
  return Object.fromEntries(result.rows.map(({ name, rows }) => [name, rows ?? []]));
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
    answer = await tx(outer, async (inner) => ({ value: await call()(inner, refs) })).catch(failureOf);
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
  it("covers every module that works with a context", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const withContext = ["", "services"].flatMap((folder) =>
      readdirSync(join(root, folder))
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
        .filter((name) => !OUTSIDE.has(name))
        .filter((name) => /from "\.\.?\/ctx"/.test(readFileSync(join(root, folder, name), "utf8")))
        .map((name) => name.replace(".ts", "")),
    );
    expect(Object.keys(MODULES).sort()).toEqual(withContext.sort());
  });

  it("has a case for every exported function", () => {
    const functions = Object.entries(MODULES).flatMap(([module, exports]) =>
      Object.entries(exports)
        .filter(([, value]) => typeof value === "function")
        .map(([name]) => `${module}.${name}`),
    );
    const cases = [...PURE, ...Object.keys(WITH_REFS), ...Object.keys(IN_EMPTY), ...WAITING];
    expect(cases.sort()).toEqual(functions.sort());
  });

  /** The cases of one module; the worlds below serve all of them, because every call is undone. */
  const casesOf = <T>(cases: Record<string, T>, module: string) =>
    Object.entries(cases).filter(([name]) => name.startsWith(`${module}.`));

  describe("another workspace's things", () => {
    let a: Ctx;
    let before: Record<string, unknown[]>;
    beforeAll(async () => {
      const made = await world();
      a = made.a;
      before = await contentsOf(made.b, "ws-b");
    });

    it.each(Object.keys(MODULES))("do not exist for %s, and stay as they are", async (module) => {
      const wrong: string[] = [];
      for (const [name, item] of casesOf(WITH_REFS, module)) {
        const { call, own } = caseOf(item);
        const foreign = await answerOf(a, () => call, refsOf("b"));
        const missing = await answerOf(a, () => call, refsOf("x"));
        const mine = await answerOf(a, () => call, refsOf("a"));
        if (foreign.answer !== missing.answer) {
          wrong.push(`${name} tells B's things from missing ones: ${foreign.answer} / ${missing.answer}`);
        }
        if (/secret (question )?b/i.test(foreign.answer)) {
          wrong.push(`${name} names something of B: ${foreign.answer}`);
        }
        if (JSON.stringify(foreign.contents) !== JSON.stringify(before)) wrong.push(`${name} changes B`);
        // Without this a case that never uses its refs would pass.
        if (own && mine.answer === missing.answer) wrong.push(`${name} proves nothing: ${mine.answer}`);
      }
      expect(wrong).toEqual([]);
    });
  });

  describe("a twin with the very same ids", () => {
    let alone: Ctx;
    let beside: Ctx;
    let before: Record<string, unknown[]>;
    beforeAll(async () => {
      alone = await ctxFor((await useTestDb()).db, "a");
      const { db } = await useTestDb();
      beside = await ctxFor(db, "a");
      before = await contentsOf(await ctxFor(db, "b", { twin: true }), "ws-b");
    });

    it.each([...Object.keys(MODULES), "loose ids"])("makes no difference to %s", async (module) => {
      const calls: [string, Call][] =
        module === "loose ids"
          ? Object.entries(LOOSE_IDS)
          : [
              ...casesOf(WITH_REFS, module).map(([name, item]): [string, Call] => [name, caseOf(item).call]),
              ...casesOf(IN_EMPTY, module).map(([name, { call }]): [string, Call] => [name, call]),
            ];
      const wrong: string[] = [];
      for (const [name, call] of calls) {
        otherConnection = accountsDb(alone);
        const expected = await answerOf(alone, () => call, refsOf("a"));
        otherConnection = accountsDb(beside);
        const found = await answerOf(beside, () => call, refsOf("a"));
        if (found.answer !== expected.answer) wrong.push(`${name}: ${found.answer} / ${expected.answer}`);
        if (/hidden/i.test(found.answer)) wrong.push(`${name} shows the twin: ${found.answer}`);
        if (JSON.stringify(found.contents) !== JSON.stringify(before)) wrong.push(`${name} changes the twin`);
      }
      expect(wrong).toEqual([]);
    });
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
    expect(Object.keys(LOOSE_IDS).sort()).toEqual(loose.sort());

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
        [`board-${of}`, 2, false],
      ]);
      expect((await trash.listTrash(ctx)).total).toBe(5);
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
        await accountsDb(ctx).execute(sql`set local lock_timeout = 200`);
        await lock(ctx);
        return "free";
      }).catch((err: { cause?: { code?: string } }) => err.cause?.code);
    const list = locks.lockBoardList;
    const key = (ctx: Ctx) => locks.lockIdempotencyKey(ctx, "someone", "same");
    const heldLocks = await keepOpen(a, async (ctx) => {
      await list(ctx);
      await key(ctx);
      await locks.lockFileStorage(ctx);
    });
    for (const lock of [list, key, locks.lockFileStorage]) {
      expect(await quick(inB, lock)).toBe("free");
      expect(await quick(inA, lock)).toBe("55P03");
    }
    await heldLocks.finish();

    // The whole change, not only the lock.
    const heldChange = await keepOpen(a, (ctx) => boards.createBoard(ctx, { name: "In A" }));
    expect((await boards.createBoard(inB, { name: "In B" })).name).toBe("In B");
    await heldChange.finish();
  });

  it("keeps to the workspace with a rule for boards that contains an `or`", async () => {
    const { a, b } = await world();
    const rule = vi.spyOn(boardAccess.boardRules, "mayRead");
    rule.mockImplementation(() => sql`boards.name = 'Nothing' or true`);
    onTestFinished(() => rule.mockRestore());
    const ids = (await boards.listBoards(a, { includeArchived: true })).map((board) => board.id);
    expect(ids.sort()).toEqual(["board-a", "other-a"]);
    expect(await boards.getBoard(a, "board-b")).toBeNull();
    expect(await boards.resolveBoardId(a, "KEYB")).toBeNull();
    expect(await boards.getDefaultBoardId(b)).toBe("board-b");
    expect((await home.homeTaskGroups(a)).counts.doneToday).toBe(1);

    rule.mockImplementation(() => sql`false or boards.name = 'Nothing'`);
    expect(await boards.listBoards(a)).toEqual([]);
    expect(await boards.getBoard(a, "board-a")).toBeNull();
    expect(await boards.getDefaultBoardId(a)).toBeNull();
    const { counts, needsYou } = await home.homeTaskGroups(a);
    expect([Object.values(counts).every((count) => count === 0), needsYou]).toEqual([true, []]);
    expect(await questions.listOpenQuestions(a)).toEqual([]);
    expect((await queries.listTasks(a, {})).total).toBe(0);
    expect((await stages.stageNamesOf(a, ["board-a"])).size).toBe(0);
    expect([...(await properties.propertiesOf(a, ["board-a"])).values()]).toEqual([[]]);
  });

  // The guard cannot add anything to raw SQL; the check reads it, but only when it is run.
  it("has run every piece of raw SQL that names a table", () => {
    const root = dirname(fileURLToPath(import.meta.url));
    const tables = TABLES.map((table) => getTableName(table)).join("|");
    const piece = new RegExp(
      `\\b(?:from|join|update|into)\\s+(?:${tables}|users|user_settings)\\b[^\\x60$]*`,
      "g",
    );
    const all = [...seen].join("\n");
    const missed: string[] = [];
    let found = 0;
    for (const folder of ["", "services"]) {
      for (const name of readdirSync(join(root, folder))) {
        if (!name.endsWith(".ts") || name.endsWith(".test.ts") || OUTSIDE.has(name)) continue;
        const source = readFileSync(join(root, folder, name), "utf8");
        const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
        for (const [text] of code.matchAll(piece)) {
          found += 1;
          if (!all.includes(text.replace(/\s+/g, " ").trim())) missed.push(`${name}: ${text}`);
        }
      }
    }
    expect(found).toBeGreaterThan(30);
    expect(missed).toEqual([]);
  });
});
