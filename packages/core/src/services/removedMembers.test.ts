import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import {
  addWorkspaceMember,
  createInvite,
  createWorkspace,
  joinWithInvite,
  removeWorkspaceMember,
} from "@taskboard/platform";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createCtx } from "../ctx";
import {
  buildAgentPrompt,
  bulkUpdateTasks,
  createBoard,
  createComment,
  createTask,
  deleteComment,
  fireDueReminders,
  getActivityFeed,
  getAgentChanges,
  getTask,
  homeTaskGroups,
  listActivity,
  listComments,
  listPeople,
  listTasks,
  listTrash,
  logActivity,
  markAssignmentsSeen,
  undoBatch,
  updateSettings,
  updateTask,
} from "../index";
import { createTestCtx, testDb } from "../testing";

const NOW = new Date("2026-01-10T09:00:00.000Z");
const LATER = new Date("2026-01-10T10:01:00.000Z");

async function setup() {
  const { db } = await useTestDb();
  const now = () => NOW;
  const owner = await createTestCtx({ db, actor: "owner", role: "owner", now });
  const sam = await createTestCtx({ db, actor: "sam", now });
  const board = await createBoard(owner, { name: "Work" });
  const samId = String(sam.userId);
  const opts = { actorId: String(owner.userId), now: NOW };
  const remove = () => removeWorkspaceMember(db, { workspaceId: owner.workspace.id, userId: samId }, opts);
  return { db, owner, sam, samId, board, opts, remove };
}

it("shows the tasks of somebody who was removed like those of a turned-off person", async () => {
  const { owner, sam, samId, board, remove } = await setup();
  const task = await createTask(owner, { boardId: board.id, title: "Theirs", assigneeId: samId });
  const done = await createTask(owner, { boardId: board.id, title: "Done", assigneeId: samId });
  const { batchId } = await bulkUpdateTasks(owner, [done.id], { assigneeId: null });
  const comment = await createComment(sam, task.id, "From Sam");
  await remove();

  const assignee = { id: samId, username: "sam", disabled: true, removed: true };
  expect(await getTask(owner, task.id)).toMatchObject({ assigneeId: samId, assignee });
  expect((await listTasks(owner, { assigneeId: samId })).tasks.map((item) => item.id)).toEqual([task.id]);
  const former = { id: samId, username: "sam", disabled: true, former: true, role: null, openTasks: 1 };
  expect((await listPeople(owner)).find((person) => person.id === samId)).toEqual(former);

  // Editing something else keeps the assignee; giving them a task or getting one back by undo does not work.
  expect((await updateTask(owner, task.id, { title: "Still theirs" })).assignee).toEqual(assignee);
  const given = { code: "invalid", message: "assigneeId: user not found" };
  await expect(
    createTask(owner, { boardId: board.id, title: "New", assigneeId: samId }),
  ).rejects.toMatchObject(given);
  await expect(updateTask(owner, done.id, { assigneeId: samId })).rejects.toMatchObject(given);
  await undoBatch(owner, String(batchId));
  expect((await getTask(owner, done.id))?.assigneeId).toBeNull();

  // The comment keeps its author, and whoever manages members may delete it.
  expect(await listComments(owner, task.id)).toMatchObject([
    { id: comment.id, authorLabel: "sam", authorUserId: samId },
  ]);
  const lee = await createTestCtx({ db: testDb(owner), actor: "lee" });
  await expect(deleteComment(lee, comment.id)).rejects.toMatchObject({ code: "forbidden" });
  expect(await deleteComment(owner, comment.id)).toBe(true);

  await updateTask(owner, task.id, { assigneeId: owner.userId });
  expect((await listPeople(owner)).map((person) => person.username)).toEqual(["lee", "owner"]);
});

it("hands reminders and questions on to the next person", async () => {
  const { owner, sam, samId, board, remove } = await setup();
  const task = await createTask(owner, {
    boardId: board.id,
    title: "Due",
    assigneeId: samId,
    dueAt: "2026-01-10T10:00:00.000Z",
    remindOffset: 0,
  });
  await createComment({ ...owner, actor: "token:agent", role: null }, task.id, "Which one?", {
    needsAnswer: true,
  });
  expect((await homeTaskGroups(owner)).needsYou).toEqual([]);
  expect((await homeTaskGroups(sam)).needsYou).toHaveLength(1);
  await remove();
  expect((await homeTaskGroups(owner)).needsYou).toHaveLength(1);
  const fired = await fireDueReminders({ ...owner, actor: "system", userId: null, role: null }, LATER);
  expect(fired.map((item) => item.recipientId)).toEqual([owner.userId]);
});

it("reminds everybody of their own, and nobody who left", async () => {
  const { db, owner, samId, board, remove } = await setup();
  const kim = await createTestCtx({ db, actor: "kim", now: () => NOW });
  const due = { dueAt: "2026-01-10T10:00:00.000Z", remindOffset: 0 };
  const give = async (title: string, assigneeId: string | null) =>
    await createTask(owner, { boardId: board.id, title, assigneeId, ...due });
  await give("Kim's", String(kim.userId));
  await give("Sam's", samId);
  await give("Nobody's", null);
  await createTask(kim, { boardId: board.id, title: "Made by Kim", assigneeId: samId, ...due });
  await remove();
  const told: Record<string, unknown> = {};
  const system = createCtx({
    ...owner,
    db,
    actor: "system",
    userId: null,
    role: null,
    onChange: ({ id, audience }) => {
      told[id] = audience?.userIds;
    },
  });
  const fired = await fireDueReminders(system, LATER);
  expect(Object.fromEntries(fired.map(({ task, recipientId }) => [task.title, recipientId]))).toEqual({
    "Kim's": kim.userId,
    "Sam's": owner.userId,
    "Nobody's": owner.userId,
    "Made by Kim": kim.userId,
  });
  expect(JSON.stringify(told)).not.toContain(samId);
  expect(Object.keys(told)).toHaveLength(4);
  expect(await fireDueReminders(system, LATER)).toEqual([]);
});

it("gives somebody who comes back their tasks and history", async () => {
  const { db, owner, sam, samId, board, opts, remove } = await setup();
  const task = await createTask(sam, { boardId: board.id, title: "Mine", assigneeId: samId });
  await remove();
  const { token } = await createInvite(db, { workspaceId: owner.workspace.id, role: "member" }, NOW, opts);
  await joinWithInvite(db, token, samId, NOW);
  expect((await getTask(owner, task.id))?.assignee).toEqual({ id: samId, username: "sam", disabled: false });
  expect((await listActivity(sam, { taskId: task.id, limit: 10 })).map((entry) => entry.actor)).toContain(
    "sam",
  );
  expect(await markAssignmentsSeen(sam, [task.id])).toBeDefined();
});

it("changes shared settings by the role in the workspace, not the one on the server", async () => {
  const { db, owner } = await setup();
  const change = { shared: { timezone: "Asia/Tokyo" } };
  const [serverAdmin, workspaceAdmin] = [
    await createTestCtx({ db, actor: "server-admin" }),
    await createTestCtx({ db, actor: "workspace-admin" }),
  ];
  const { users, workspaceMembers } = schema;
  await db
    .update(users)
    .set({ role: "admin" })
    .where(eq(users.id, String(serverAdmin.userId)));
  await db
    .update(workspaceMembers)
    .set({ role: "admin" })
    .where(eq(workspaceMembers.userId, String(workspaceAdmin.userId)));
  await expect(updateSettings(serverAdmin, change)).rejects.toMatchObject({ code: "forbidden" });
  expect((await updateSettings(workspaceAdmin, change)).shared.timezone).toBe("Asia/Tokyo");

  // Somebody who was removed after their request came in changes nothing.
  const { workspace } = owner;
  const member = { workspaceId: workspace.id, userId: String(workspaceAdmin.userId) };
  await removeWorkspaceMember(db, member, { actorId: String(owner.userId) });
  await expect(updateSettings(workspaceAdmin, change)).rejects.toMatchObject({ code: "not_found" });
});

it("knows nothing about people of another workspace", async () => {
  const { db, owner, samId, board, opts, remove } = await setup();
  const other = await createWorkspace(db, { name: "Other", slug: "other" }, opts);
  const kim = await createTestCtx({
    db,
    actor: "kim",
    workspace: { id: other.id, slug: "other", name: "Other", timezone: "UTC" },
  });
  const inOther = createCtx({ ...kim, db });
  await addWorkspaceMember(db, { workspaceId: other.id, userId: samId, role: "member" }, NOW);
  const theirs = await createBoard(inOther, { name: "Theirs" });
  await createTask(inOther, { boardId: theirs.id, title: "Elsewhere", assigneeId: samId });
  await remove();
  expect((await listPeople(owner)).map((person) => person.username)).toEqual(["owner"]);
  const outcomes = await Promise.all(
    [String(kim.userId), samId, "nobody"].map((assigneeId) =>
      createTask(owner, { boardId: board.id, title: "New", assigneeId }).catch((err: Error) => err.message),
    ),
  );
  expect(new Set(outcomes)).toEqual(new Set(["assigneeId: user not found"]));
  expect((await listPeople(inOther)).find((person) => person.id === samId)).toMatchObject({
    disabled: false,
    openTasks: 1,
  });
});

it("keeps calling somebody what they were called when they left, and names nobody from outside", async () => {
  const { db, owner, samId, board, opts, remove } = await setup();
  const carol = await createTestCtx({ db, actor: "carol", now: () => NOW });
  const task = await createTask(owner, { boardId: board.id, title: "Theirs", assigneeId: samId });
  const open = await createTask(owner, { boardId: board.id, title: "Open", assigneeId: samId });
  await remove();
  const rename = (username: string) =>
    db.update(schema.users).set({ username }).where(eq(schema.users.id, samId));
  await rename("new-life");

  await updateTask(owner, task.id, { assigneeId: String(carol.userId) });
  const [entry] = await listActivity(owner, { taskId: task.id, limit: 1 });
  expect(entry?.details).toMatchObject({
    changes: { assigneeId: { fromUser: { id: samId, username: "sam" }, toUser: { username: "carol" } } },
  });
  // An entry from before names were stored with it.
  await db
    .update(schema.taskActivity)
    .set({ details: { changes: { assigneeId: { from: samId, to: String(carol.userId) } } } })
    .where(eq(schema.taskActivity.id, String(entry?.id)));
  const everything = async () =>
    JSON.stringify([
      await listActivity(owner, { taskId: task.id, limit: 10 }),
      await listActivity(owner, { boardId: board.id, limit: 50 }),
      await getActivityFeed(owner),
      await listPeople(owner),
      await getTask(owner, open.id),
      await listTasks(owner, {}),
      await homeTaskGroups(owner),
      await buildAgentPrompt(owner, open.id),
      await getAgentChanges(owner),
      await listTrash(owner),
    ]);
  const seen = await everything();
  expect(seen).toContain(`"fromUser":{"id":"${samId}","username":"sam"}`);
  expect(seen).not.toContain("new-life");
  expect((await listPeople(owner)).find((person) => person.id === samId)).toMatchObject({ username: "sam" });

  // Somebody who was never here has no name, even when an entry has their id.
  const stranger = await createTestCtx({
    db,
    actor: "stranger",
    workspace: { id: "elsewhere", slug: "elsewhere", name: "Elsewhere", timezone: "UTC" },
  });
  const strangerId = String(stranger.userId);
  await logActivity(owner, {
    taskId: task.id,
    boardId: board.id,
    action: "task.updated",
    details: { changes: { assigneeId: { from: strangerId, to: samId } } },
  });
  const [odd] = await listActivity(owner, { taskId: task.id, limit: 1 });
  expect(odd?.details).toMatchObject({
    changes: { assigneeId: { fromUser: { username: strangerId }, toUser: { username: "sam" } } },
  });

  // Back in the workspace they are called what they call themselves, and later what that was then.
  await addWorkspaceMember(db, { workspaceId: owner.workspace.id, userId: samId, role: "member" }, NOW);
  expect((await getTask(owner, open.id))?.assignee).toEqual({
    id: samId,
    username: "new-life",
    disabled: false,
  });
  await removeWorkspaceMember(db, { workspaceId: owner.workspace.id, userId: samId }, opts);
  await rename("yet-another");
  expect((await getTask(owner, open.id))?.assignee).toMatchObject({ username: "new-life", removed: true });
});
