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
  bulkUpdateTasks,
  createBoard,
  createComment,
  createTask,
  deleteComment,
  fireDueReminders,
  getTask,
  homeTaskGroups,
  listActivity,
  listComments,
  listPeople,
  listTasks,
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
