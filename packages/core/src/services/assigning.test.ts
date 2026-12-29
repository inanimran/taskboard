import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  activityUnseenCounts,
  boardCards,
  bulkUpdateTasks,
  calendarTasks,
  completeTask,
  confirmReminders,
  createBoard,
  createComment,
  createTask,
  deleteTask,
  duplicateTask,
  fireDueReminders,
  getAgentChanges,
  getTask,
  homeTaskGroups,
  listActivity,
  listSubtasks,
  listTasks,
  markAssignmentsSeen,
  moveTask,
  restoreTask,
  undoBatch,
  updateTask,
  validateAssignee,
} from "../index";
import { createTestCtx, testDb } from "../testing";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

const uid = (value: string | null): string => must(value);

async function setDisabled(db: Db, userId: string, disabled: boolean): Promise<void> {
  await db
    .update(schema.users)
    .set({ disabledAt: disabled ? new Date().toISOString() : null })
    .where(eq(schema.users.id, userId));
}

async function expectInvalid(fn: () => Promise<unknown>, text?: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    expect(error).toMatchObject({ code: "invalid" });
    if (text) expect(String((error as Error).message)).toContain(text);
    return;
  }
  throw new Error("expected invalid error");
}

describe("assigning tasks", () => {
  it("validates assignees, supports subtasks with another person, and sets the notice stamp", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const owner = await createTestCtx({ db: testDb(alice), actor: "owner", role: "owner", now: () => now });
    expect(uid(owner.userId)).toBeTruthy();
    const board = await createBoard(alice, { name: "Assigning" });

    const assigned = await createTask(alice, {
      boardId: board.id,
      title: "For Bob",
      assigneeId: uid(bob.userId),
    });
    expect(assigned.assigneeId).toBe(uid(bob.userId));
    expect(assigned.assignee).toEqual({ id: uid(bob.userId), username: "bob", disabled: false });
    expect(assigned.assignedBy).toBe("alice");
    expect(assigned.assignedAt).toBe(now.toISOString());
    expect(assigned.assignmentSeenAt).toBeNull();

    const child = await createTask(alice, {
      boardId: board.id,
      title: "For Carol",
      parentTaskId: assigned.id,
      assigneeId: uid(carol.userId),
    });
    expect(child.parentTaskId).toBe(assigned.id);
    expect(child.assigneeId).toBe(uid(carol.userId));
    expect(must(await getTask(alice, assigned.id)).assigneeId).toBe(uid(bob.userId));

    const self = await createTask(bob, { boardId: board.id, title: "Mine", assigneeId: uid(bob.userId) });
    expect(self.assignmentSeenAt).toBe(self.assignedAt);
    expect((await homeTaskGroups(bob, now)).assignedToYou.map((task) => task.id)).toEqual([assigned.id]);
    expect((await homeTaskGroups(alice, now)).assignedToYou).toEqual([]);

    const agent = { ...alice, actor: "token:bot", role: null };
    now = new Date("2026-12-22T10:05:00.000Z");
    const fromAgent = await createTask(agent, {
      boardId: board.id,
      title: "Agent assigned",
      assigneeId: uid(alice.userId),
    });
    expect(fromAgent.assignmentSeenAt).toBeNull();
    expect((await homeTaskGroups(alice, now)).assignedToYou.map((task) => task.id)).toEqual([fromAgent.id]);
    expect((await activityUnseenCounts(alice)).assignments).toBe(1);

    await expectInvalid(
      () => createTask(alice, { boardId: board.id, title: "Nope", assigneeId: "missing-user" }),
      "user not found",
    );
    const changeable = await createTask(alice, {
      boardId: board.id,
      title: "Changeable",
      assigneeId: uid(alice.userId),
    });
    await setDisabled(testDb(alice), uid(bob.userId), true);
    await expectInvalid(
      () => createTask(alice, { boardId: board.id, title: "Off", assigneeId: uid(bob.userId) }),
      "disabled",
    );
    await expectInvalid(() => updateTask(alice, changeable.id, { assigneeId: uid(bob.userId) }), "disabled");
    // Editing another field or re-sending the current disabled assignee still works.
    expect((await updateTask(alice, self.id, { title: "Still mine" })).assigneeId).toBe(uid(bob.userId));
    expect(
      (await updateTask(alice, self.id, { title: "Still mine 2", assigneeId: uid(bob.userId) })).assigneeId,
    ).toBe(uid(bob.userId));
    await expectInvalid(
      () => updateTask(alice, changeable.id, { assigneeId: "missing-user" }),
      "user not found",
    );

    const cleared = await updateTask(alice, self.id, { assigneeId: null });
    expect(cleared.assigneeId).toBeNull();
    expect(cleared.assignee).toBeNull();
    expect(cleared.assignedAt).toBeNull();
    expect(cleared.assignedBy).toBeNull();
    expect(cleared.assignmentSeenAt).toBeNull();
    expect(await validateAssignee(alice, null)).toBeNull();
  });

  it("allows undoing an assignment only to the latest previous person even when turned off", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const dave = await createTestCtx({ db: testDb(alice), actor: "dave", now: () => now });
    const board = await createBoard(alice, { name: "Undo assignee" });
    const task = await createTask(alice, {
      boardId: board.id,
      title: "Undo me",
      assigneeId: uid(carol.userId),
    });
    now = new Date("2026-12-22T10:01:00.000Z");
    await updateTask(alice, task.id, { assigneeId: uid(bob.userId) });
    await setDisabled(testDb(alice), uid(carol.userId), true);

    await expectInvalid(
      () => createTask(alice, { boardId: board.id, title: "New", assigneeId: uid(carol.userId) }),
      "disabled",
    );
    const other = await createTask(alice, { boardId: board.id, title: "Other task" });
    await expectInvalid(() => updateTask(alice, other.id, { assigneeId: uid(carol.userId) }), "disabled");

    now = new Date("2026-12-22T10:02:00.000Z");
    // An ordinary edit never assigns a turned-off person, not even the previous one.
    await expectInvalid(() => updateTask(alice, task.id, { assigneeId: uid(carol.userId) }), "disabled");
    const undo = { assigneeId: uid(carol.userId), undo: { assigneeId: uid(bob.userId) } };
    const restored = await updateTask(alice, task.id, undo);
    expect(restored.assigneeId).toBe(uid(carol.userId));
    // Sending the same undo again changes nothing.
    expect((await updateTask(alice, task.id, undo)).assignedAt).toBe(restored.assignedAt);
    expect(restored.assignedBy).toBe("alice");
    expect(restored.assignedAt).toBe(now.toISOString());
    expect(restored.assignmentSeenAt).toBe(now.toISOString());
    await setDisabled(testDb(alice), uid(carol.userId), false);
    expect((await homeTaskGroups(carol, now)).assignedToYou.map((item) => item.id)).not.toContain(task.id);

    const older = await createTask(alice, {
      boardId: board.id,
      title: "Older person",
      assigneeId: uid(carol.userId),
    });
    now = new Date("2026-12-22T10:03:00.000Z");
    await updateTask(alice, older.id, { assigneeId: uid(bob.userId) });
    now = new Date("2026-12-22T10:04:00.000Z");
    await updateTask(alice, older.id, { assigneeId: uid(dave.userId) });
    await setDisabled(testDb(alice), uid(carol.userId), true);
    // Carol had it before Bob, so taking back the change to Dave can't bring her back.
    const backToCarol = (from: typeof bob) =>
      updateTask(alice, older.id, { assigneeId: uid(carol.userId), undo: { assigneeId: uid(from.userId) } });
    await expectInvalid(() => backToCarol(dave), "disabled");
    await expect(backToCarol(bob)).rejects.toMatchObject({ code: "conflict" });
    await expectInvalid(() => updateTask(alice, older.id, { undo: { assigneeId: null } }), "assigneeId");
  });

  it("uses the newest same-time assignee change when deciding who may be restored", async () => {
    const sameTime = new Date("2026-12-22T10:10:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => sameTime });
    // Without a matching index scan the tie has to be settled by the query's own seq order.
    await testDb(alice).execute(sql`set enable_indexscan = off`);
    await testDb(alice).execute(sql`set enable_indexonlyscan = off`);
    await testDb(alice).execute(sql`set enable_bitmapscan = off`);
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => sameTime });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => sameTime });
    const dave = await createTestCtx({ db: testDb(alice), actor: "dave", now: () => sameTime });
    const board = await createBoard(alice, { name: "Same time assignee" });
    // Two changes at the same timestamp: newest moves carol -> dave, so carol can be restored.
    const canRestore = await createTask(alice, {
      boardId: board.id,
      title: "Same time restore",
      assigneeId: uid(bob.userId),
    });
    await updateTask(alice, canRestore.id, { assigneeId: uid(carol.userId) });
    await updateTask(alice, canRestore.id, { assigneeId: uid(dave.userId) });
    // Two changes at the same timestamp: newest moves bob -> dave, so carol cannot be restored.
    const cannotRestore = await createTask(alice, {
      boardId: board.id,
      title: "Same time refuse",
      assigneeId: uid(carol.userId),
    });
    await updateTask(alice, cannotRestore.id, { assigneeId: uid(bob.userId) });
    await updateTask(alice, cannotRestore.id, { assigneeId: uid(dave.userId) });
    await setDisabled(testDb(alice), uid(carol.userId), true);

    const undo = { assigneeId: uid(carol.userId), undo: { assigneeId: uid(dave.userId) } };
    const restored = await updateTask(alice, canRestore.id, undo);
    expect(restored.assigneeId).toBe(uid(carol.userId));
    await expectInvalid(() => updateTask(alice, cannotRestore.id, undo), "disabled");
  });

  describe("undoing several assignee changes", () => {
    async function setup() {
      const alice = await createTestCtx({ actor: "alice" });
      const people = ["bob", "carol", "dave"].map((actor) => createTestCtx({ db: testDb(alice), actor }));
      const [bob, carol, dave] = (await Promise.all(people)).map((ctx) => uid(ctx.userId)) as [
        string,
        string,
        string,
      ];
      const board = await createBoard(alice, { name: "Undo chain" });
      const { id } = await createTask(alice, { boardId: board.id, title: "Chain" });
      const give = (to: string | null) => updateTask(alice, id, { assigneeId: to });
      /** Takes back the change that gave the task from `to` to `from`. */
      const undo = async (from: string | null, to: string | null) =>
        (await updateTask(alice, id, { assigneeId: to, undo: { assigneeId: from } })).assigneeId;
      return { alice, id, bob, carol, dave, give, undo };
    }

    it("takes back two and three changes in a row", async () => {
      const { bob, carol, give, undo } = await setup();
      await give(bob);
      await give(carol);
      expect(await undo(carol, bob)).toBe(bob);
      expect(await undo(bob, null)).toBeNull();

      await give(bob);
      await give(null);
      await give(carol);
      expect(await undo(carol, null)).toBeNull();
      expect(await undo(null, bob)).toBe(bob);
      expect(await undo(bob, null)).toBeNull();
    });

    it("puts turned-off people back along the way, who had the task right before each change", async () => {
      const { alice, bob, carol, give, undo } = await setup();
      for (const person of [bob, carol, bob]) await give(person);
      await setDisabled(testDb(alice), bob, true);
      await setDisabled(testDb(alice), carol, true);
      await expectInvalid(() => give(carol), "disabled");
      expect(await undo(bob, carol)).toBe(carol);
      expect(await undo(carol, bob)).toBe(bob);
      expect(await undo(bob, null)).toBeNull();
      // Everything is taken back, so nobody had it before.
      await expectInvalid(() => undo(null, bob), "disabled");
    });

    it("undoes a change that was made again after an undo", async () => {
      const { alice, bob, carol, give, undo } = await setup();
      await give(bob);
      await give(carol);
      expect(await undo(carol, bob)).toBe(bob);
      await give(carol);
      await setDisabled(testDb(alice), bob, true);
      expect(await undo(carol, bob)).toBe(bob);
      expect(await undo(bob, null)).toBeNull();
    });

    it("refuses when somebody else has the task, or a turned-off person had it only long before", async () => {
      const { alice, bob, carol, dave, give, undo } = await setup();
      for (const person of [bob, carol, dave]) await give(person);
      await expect(undo(carol, bob)).rejects.toMatchObject({ code: "conflict" });
      await setDisabled(testDb(alice), bob, true);
      await expectInvalid(() => undo(dave, bob), "disabled");
      expect(await undo(dave, carol)).toBe(carol);
      expect(await undo(carol, bob)).toBe(bob);
    });

    it("works mixed with undoing a bulk edit of the same task", async () => {
      const { alice, id, bob, carol, dave, give, undo } = await setup();
      const bulk = async (assigneeId: string) =>
        String((await bulkUpdateTasks(alice, [id], { assigneeId })).batchId);
      await give(carol);
      await give(bob);
      const toDave = await bulk(dave);
      await give(alice.userId);
      for (const person of [bob, carol, dave]) await setDisabled(testDb(alice), person, true);
      expect(await undo(alice.userId, dave)).toBe(dave);
      expect((await undoBatch(alice, toDave)).status).toBe("undone");
      expect(await undo(bob, carol)).toBe(carol);
      expect(await undo(carol, null)).toBeNull();

      // Dave got the task back by hand, so his batch can be undone; that takes the later changes along.
      for (const person of [bob, dave]) await setDisabled(testDb(alice), person, false);
      await give(bob);
      await give(alice.userId);
      const again = await bulk(dave);
      await give(null);
      await give(dave);
      await setDisabled(testDb(alice), bob, true);
      expect((await undoBatch(alice, again)).status).toBe("undone");
      expect(await undo(alice.userId, bob)).toBe(bob);
    });
  });

  it("filters tasks, board cards and the calendar by me, unassigned and user ids", async () => {
    const alice = await createTestCtx({ actor: "alice" });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob" });
    const board = await createBoard(alice, { name: "Filters" });
    const forAlice = await createTask(alice, {
      boardId: board.id,
      title: "Alice",
      assigneeId: uid(alice.userId),
      dueAt: "2026-12-23",
    });
    const forBob = await createTask(alice, {
      boardId: board.id,
      title: "Bob",
      assigneeId: uid(bob.userId),
      dueAt: "2026-12-23",
    });
    const nobody = await createTask(alice, {
      boardId: board.id,
      title: "Nobody",
      dueAt: "2026-12-23",
    });
    const ids = async (filter: string | string[]) =>
      (await listTasks(alice, { boardId: board.id, assigneeId: filter })).tasks.map((task) => task.id).sort();

    expect(await ids("me")).toEqual([forAlice.id]);
    expect(await ids("unassigned")).toEqual([nobody.id]);
    expect(await ids(uid(bob.userId))).toEqual([forBob.id]);
    expect(await ids(["me", "unassigned"])).toEqual([forAlice.id, nobody.id].sort());
    expect(await ids("me,unassigned")).toEqual([forAlice.id, nobody.id].sort());
    const agent = { ...alice, actor: "token:bot", role: null };
    expect(
      (await listTasks(agent, { boardId: board.id, assigneeId: "me" })).tasks.map((task) => task.id),
    ).toEqual([forAlice.id]);

    const cards = await boardCards(alice, board.id, { assigneeId: ["me", "unassigned"] });
    expect(
      cards.columns
        .flatMap((column) => column.tasks)
        .map((task) => task.id)
        .sort(),
    ).toEqual([forAlice.id, nobody.id].sort());
    const calendar = await calendarTasks(alice, "2026-12-23", "2026-12-23", {
      assigneeId: [uid(bob.userId), "unassigned"],
    });
    expect(calendar.map((task) => task.id).sort()).toEqual([forBob.id, nobody.id].sort());
  });

  it("snapshots assignee names in activity and agent changes", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const board = await createBoard(alice, { name: "History" });
    const task = await createTask(alice, {
      boardId: board.id,
      title: "Tracked",
      assigneeId: uid(bob.userId),
    });
    const created = await listActivity(alice, { taskId: task.id, limit: 10 });
    expect(created.find((entry) => entry.action === "task.created")?.details).toMatchObject({
      assigneeId: uid(bob.userId),
      assignee: { id: uid(bob.userId), username: "bob" },
    });
    now = new Date("2026-12-22T10:01:00.000Z");
    const agent = { ...alice, actor: "token:bot", role: null };
    await updateTask(agent, task.id, { assigneeId: uid(carol.userId) });
    await alice.server
      .update(schema.users)
      .set({ username: "caroline" })
      .where(eq(schema.users.id, uid(carol.userId)));
    const entries = await listActivity(alice, { taskId: task.id, limit: 10 });
    const updated = entries.find((entry) => entry.action === "task.updated");
    expect(updated?.details?.changes).toMatchObject({
      assigneeId: {
        from: uid(bob.userId),
        to: uid(carol.userId),
        fromUser: { id: uid(bob.userId), username: "bob" },
        toUser: { id: uid(carol.userId), username: "carol" },
      },
    });
    const change = await getAgentChanges(carol);
    expect(change.entries[0]?.changes.fields).toContainEqual({
      field: "assignee",
      label: "Assignee",
      from: { id: uid(bob.userId), name: "bob" },
      to: { id: uid(carol.userId), name: "carol" },
    });
  });

  it("marks only the caller's assignment notices seen and emits a targeted event", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const board = await createBoard(alice, { name: "Notice" });
    const task = await createTask(alice, {
      boardId: board.id,
      title: "Notice",
      assigneeId: uid(bob.userId),
    });
    const updatedAt = task.updatedAt;
    expect((await homeTaskGroups(bob, now)).assignedToYou.map((t) => t.id)).toEqual([task.id]);
    expect((await activityUnseenCounts(bob)).assignments).toBe(1);
    expect(await markAssignmentsSeen(alice, [task.id])).toEqual([]);
    expect((await homeTaskGroups(bob, now)).assignedToYou).toHaveLength(1);
    now = new Date("2026-12-22T10:01:00.000Z");
    const events: unknown[] = [];
    const tracking = {
      ...bob,
      onChange: (event: { action: string; audience?: unknown }) => events.push(event),
    };
    expect(await markAssignmentsSeen(tracking, [task.id])).toEqual([task.id]);
    expect(await markAssignmentsSeen(tracking, [task.id])).toEqual([]);
    expect((await getTask(bob, task.id))?.updatedAt).toBe(updatedAt);
    expect((await getTask(bob, task.id))?.assignmentSeenAt).toBe(now.toISOString());
    expect((await homeTaskGroups(bob, now)).assignedToYou).toEqual([]);
    expect((await activityUnseenCounts(bob)).assignments).toBe(0);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entity: "task",
          action: "assignment_seen",
          audience: { userIds: [uid(bob.userId)] },
        }),
      ]),
    );
  });

  it("bulk assigns selected tasks without cascading, and undo restores even a disabled person", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const board = await createBoard(alice, { name: "Bulk" });
    const parent = await createTask(alice, { boardId: board.id, title: "Parent" });
    const child = await createTask(alice, {
      boardId: board.id,
      title: "Child",
      parentTaskId: parent.id,
    });
    const other = await createTask(alice, { boardId: board.id, title: "Other" });

    const invalid = await createTask(alice, { boardId: board.id, title: "Temp" });
    await setDisabled(testDb(alice), uid(bob.userId), true);
    await expectInvalid(
      () => bulkUpdateTasks(alice, [invalid.id], { assigneeId: uid(bob.userId) }),
      "disabled",
    );
    await setDisabled(testDb(alice), uid(bob.userId), false);

    now = new Date("2026-12-22T10:05:00.000Z");
    const batch = await bulkUpdateTasks(alice, [parent.id, other.id], { assigneeId: uid(bob.userId) });
    expect(must(await getTask(alice, parent.id)).assignee).toMatchObject({ username: "bob" });
    expect(must(await getTask(alice, parent.id)).assignmentSeenAt).toBeNull();
    expect(must(await getTask(alice, other.id)).assigneeId).toBe(uid(bob.userId));
    expect(must(await getTask(alice, child.id)).assigneeId).toBeNull();

    await setDisabled(testDb(alice), uid(bob.userId), true);
    now = new Date("2026-12-22T10:06:00.000Z");
    const undone = await undoBatch(alice, must(batch.batchId));
    expect(undone).toMatchObject({ undone: true, status: "undone" });
    const restored = must(await getTask(alice, parent.id));
    expect(restored.assigneeId).toBeNull();
    expect(restored.assignedAt).toBeNull();
    expect(restored.assignmentSeenAt).toBeNull();

    // Undo a batch that assigned a person who is turned off afterwards: put them back.
    const task = await createTask(alice, { boardId: board.id, title: "Restore disabled" });
    await setDisabled(testDb(alice), uid(bob.userId), false);
    const toDisabled = await bulkUpdateTasks(alice, [task.id], { assigneeId: uid(bob.userId) });
    await setDisabled(testDb(alice), uid(bob.userId), true);
    now = new Date("2026-12-22T10:07:00.000Z");
    expect((await undoBatch(alice, must(toDisabled.batchId))).status).toBe("undone");
    expect(must(await getTask(alice, task.id)).assigneeId).toBeNull();

    // Assign to Carol, then a newer change to Bob; undo leaves the newer change alone.
    await setDisabled(testDb(alice), uid(bob.userId), false);
    const assignBatch = await bulkUpdateTasks(alice, [task.id], { assigneeId: uid(carol.userId) });
    await updateTask(alice, task.id, { assigneeId: uid(bob.userId) });
    const skipped = await undoBatch(alice, must(assignBatch.batchId));
    expect(skipped.status).toBe("partially_undone");
    expect(skipped.skipped).toContain("assigneeId");
    expect(must(await getTask(alice, task.id)).assigneeId).toBe(uid(bob.userId));

    // Undoing an assignment that came from a disabled account edits the metadata and hides the notice.
    const before = await createTask(alice, {
      boardId: board.id,
      title: "From disabled",
      assigneeId: uid(bob.userId),
    });
    await setDisabled(testDb(alice), uid(bob.userId), true);
    const away = await bulkUpdateTasks(alice, [before.id], { assigneeId: null });
    now = new Date("2026-12-22T10:08:00.000Z");
    expect((await undoBatch(alice, must(away.batchId))).status).toBe("undone");
    const restoredDisabled = must(await getTask(alice, before.id));
    expect(restoredDisabled.assigneeId).toBe(uid(bob.userId));
    expect(restoredDisabled.assignee?.disabled).toBe(true);
    expect(restoredDisabled.assignedBy).toBe("alice");
    expect(restoredDisabled.assignedAt).toBe(now.toISOString());
    expect(restoredDisabled.assignmentSeenAt).toBe(now.toISOString());
    expect((await homeTaskGroups(bob, now)).assignedToYou.map((task) => task.id)).not.toContain(before.id);
  });

  it("duplicates, repeats, moves and trashes assignments with the right notice and disabled handling", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const board = await createBoard(alice, { name: "Copy" });
    const otherBoard = await createBoard(alice, { name: "Other" });
    const parent = await createTask(alice, {
      boardId: board.id,
      title: "Parent",
      assigneeId: uid(bob.userId),
      dueAt: "2026-12-23",
      recurrence: "daily",
    });
    const child = await createTask(alice, {
      boardId: board.id,
      title: "Child",
      parentTaskId: parent.id,
      assigneeId: uid(carol.userId),
    });

    now = new Date("2026-12-22T10:05:00.000Z");
    const copy = await duplicateTask(alice, parent.id);
    expect(copy.task.assigneeId).toBe(uid(bob.userId));
    expect(copy.task.assignmentSeenAt).toBeNull();
    const copiedChild = must((await listSubtasks(alice, copy.task.id))[0]);
    expect(copiedChild.assigneeId).toBe(uid(carol.userId));

    const selfCopy = await duplicateTask(bob, parent.id);
    expect(selfCopy.task.assigneeId).toBe(uid(bob.userId));
    expect(selfCopy.task.assignmentSeenAt).toBe(selfCopy.task.assignedAt);

    await setDisabled(testDb(alice), uid(carol.userId), true);
    const droppedCopy = await duplicateTask(alice, parent.id);
    expect(droppedCopy.task.assigneeId).toBe(uid(bob.userId));
    const droppedChild = must((await listSubtasks(alice, droppedCopy.task.id))[0]);
    expect(droppedChild.assigneeId).toBeNull();

    // Repeating occurrences keep enabled assignees without a fresh notice, and drop disabled ones.
    now = new Date("2026-12-22T10:10:00.000Z");
    const completed = await completeTask(alice, parent.id, { at: now.toISOString() });
    const spawned = must(completed.spawned);
    expect(spawned.assigneeId).toBe(uid(bob.userId));
    expect(spawned.assignmentSeenAt).toBe(now.toISOString());
    expect(spawned.assignedAt).toBe(now.toISOString());
    const spawnedChild = must((await listSubtasks(alice, spawned.id))[0]);
    expect(spawnedChild.assigneeId).toBeNull();

    const repeatAgain = await createTask(alice, {
      boardId: board.id,
      title: "Later repeat",
      assigneeId: uid(bob.userId),
      dueAt: "2026-12-23",
      recurrence: "daily",
    });
    await setDisabled(testDb(alice), uid(bob.userId), true);
    now = new Date("2026-12-22T10:15:00.000Z");
    const repeatDrop = await completeTask(alice, repeatAgain.id, { at: now.toISOString() });
    expect(must(repeatDrop.spawned).assigneeId).toBeNull();
    await setDisabled(testDb(alice), uid(bob.userId), false);

    // Moving keeps the assignment on root and subtask.
    const moved = await moveTask(alice, parent.id, { boardId: otherBoard.id });
    expect(moved.assigneeId).toBe(uid(bob.userId));
    expect(moved.assignedAt).toBe(parent.assignedAt);
    expect(must(await getTask(alice, child.id)).assigneeId).toBe(uid(carol.userId));

    // Trashing clears the unseen notice and restore keeps the assignment without a notice.
    const noticeTask = await createTask(alice, {
      boardId: board.id,
      title: "Trash notice",
      assigneeId: uid(bob.userId),
    });
    expect((await homeTaskGroups(bob, now)).assignedToYou.map((t) => t.id)).toContain(noticeTask.id);
    await deleteTask(alice, noticeTask.id);
    await restoreTask(alice, noticeTask.id);
    const restored = must(await getTask(alice, noticeTask.id));
    expect(restored.assigneeId).toBe(uid(bob.userId));
    expect(restored.assignmentSeenAt).not.toBeNull();
    expect((await homeTaskGroups(bob, now)).assignedToYou.map((t) => t.id)).not.toContain(noticeTask.id);
  });

  it("keeps an undated subtask assigned to me in noDate after its notice is seen", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const board = await createBoard(alice, { name: "Undated" });
    const notMine = await createTask(alice, {
      boardId: board.id,
      title: "Bob's main",
      assigneeId: bob.userId,
    });
    const mineUnderBob = await createTask(bob, {
      boardId: board.id,
      title: "My subtask",
      parentTaskId: notMine.id,
      assigneeId: alice.userId,
    });
    const sharedMain = await createTask(alice, { boardId: board.id, title: "Shared main" });
    const mineUnderShared = await createTask(bob, {
      boardId: board.id,
      title: "Mine under shared",
      parentTaskId: sharedMain.id,
      assigneeId: alice.userId,
    });
    const unassignedChild = await createTask(alice, {
      boardId: board.id,
      title: "Unassigned child",
      parentTaskId: sharedMain.id,
    });
    const before = await homeTaskGroups(alice, now);
    expect(before.assignedToYou.map((task) => task.id).sort()).toEqual(
      [mineUnderBob.id, mineUnderShared.id].sort(),
    );
    expect(before.noDate.map((task) => task.id).sort()).toEqual(
      [mineUnderBob.id, sharedMain.id, mineUnderShared.id].sort(),
    );
    expect(before.noDate.find((task) => task.id === mineUnderBob.id)?.parentTitle).toBe("Bob's main");
    expect(before.noDate.map((task) => task.id)).not.toContain(unassignedChild.id);
    expect(before.counts.noDate).toBe(3);

    now = new Date("2026-12-22T10:05:00.000Z");
    expect((await markAssignmentsSeen(alice, [mineUnderBob.id, mineUnderShared.id])).sort()).toEqual(
      [mineUnderBob.id, mineUnderShared.id].sort(),
    );
    const after = await homeTaskGroups(alice, now);
    expect(after.assignedToYou).toEqual([]);
    expect(after.noDate.map((task) => task.id).sort()).toEqual(before.noDate.map((task) => task.id).sort());
    expect(new Set(after.noDate.map((task) => task.id)).size).toBe(after.noDate.length);
    expect(after.counts.noDate).toBe(3);
  });

  it("routes reminders to one recipient and lets only that person confirm", async () => {
    let now = new Date("2026-12-22T09:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const dave = await createTestCtx({ db: testDb(alice), actor: "dave", now: () => now });
    const owner = await createTestCtx({ db: testDb(alice), actor: "owner", role: "owner", now: () => now });
    const board = await createBoard(alice, { name: "Reminders" });
    const due = "2026-12-22T10:00:00.000Z";
    const make = (ctx: typeof alice, title: string, extra: Record<string, unknown> = {}) =>
      createTask(ctx, { boardId: board.id, title, dueAt: due, remindOffset: 0, ...extra });

    const assigned = await make(alice, "Assigned", { assigneeId: uid(bob.userId) });
    const unassigned = await make(alice, "Unassigned");
    const agent = { ...alice, actor: "token:bot", role: null };
    const agentMade = await createTask(agent, {
      boardId: board.id,
      title: "Agent made",
      dueAt: due,
      remindOffset: 0,
    });
    const assignedDisabled = await make(alice, "Assigned disabled", { assigneeId: uid(carol.userId) });
    const disabledCreator = await make(dave, "Disabled creator");
    const ownerFallback = await make(dave, "Owner fallback", { assigneeId: uid(carol.userId) });
    await setDisabled(testDb(alice), uid(carol.userId), true);
    await setDisabled(testDb(alice), uid(dave.userId), true);

    now = new Date("2026-12-22T10:00:00.000Z");
    const fired = await fireDueReminders(alice, now);
    expect(fired.map((item) => item.task.id).sort()).toEqual(
      [
        assigned.id,
        unassigned.id,
        agentMade.id,
        assignedDisabled.id,
        disabledCreator.id,
        ownerFallback.id,
      ].sort(),
    );

    const reminderIds = async (ctx: typeof alice) =>
      (await homeTaskGroups(ctx, now)).reminders.map((t) => t.id).sort();
    expect(await reminderIds(bob)).toEqual([assigned.id]);
    expect(await reminderIds(alice)).toEqual([unassigned.id, agentMade.id, assignedDisabled.id].sort());
    expect(await reminderIds(agent)).toEqual([unassigned.id, agentMade.id, assignedDisabled.id].sort());
    expect(await reminderIds(owner)).toEqual([disabledCreator.id, ownerFallback.id].sort());
    expect(await reminderIds(carol)).toEqual([]);
    expect(await reminderIds(dave)).toEqual([]);

    expect((await activityUnseenCounts(bob)).reminders).toBe(1);
    expect((await activityUnseenCounts(alice)).reminders).toBe(3);
    expect((await activityUnseenCounts(owner)).reminders).toBe(2);

    // Only the current recipient may confirm; others are ignored without error.
    expect(await confirmReminders(alice, [assigned.id])).toEqual([]);
    expect(must(await getTask(bob, assigned.id)).reminderSeenAt).toBeNull();
    expect(await confirmReminders(bob, [assigned.id])).toEqual([assigned.id]);
    expect((await homeTaskGroups(bob, now)).reminders).toEqual([]);
    expect((await activityUnseenCounts(bob)).reminders).toBe(0);

    // A confirmed reminder stays confirmed after reassignment.
    await setDisabled(testDb(alice), uid(carol.userId), false);
    const reassigned = await updateTask(alice, assigned.id, { assigneeId: uid(carol.userId) });
    expect(reassigned.reminderSeenAt).not.toBeNull();
    expect(await reminderIds(carol)).not.toContain(assigned.id);

    // Reassigning an unconfirmed reminder moves it to the new recipient at once.
    const moved = await updateTask(alice, unassigned.id, { assigneeId: uid(carol.userId) });
    expect(moved.reminderSeenAt).toBeNull();
    expect(await reminderIds(alice)).not.toContain(unassigned.id);
    expect(await reminderIds(carol)).toContain(unassigned.id);
    expect(await confirmReminders(carol, [unassigned.id])).toEqual([unassigned.id]);
    expect(await confirmReminders(carol, [disabledCreator.id])).toEqual([]);

    // Fire events carry only the recipient as audience.
    const audiences = new Map<string, unknown>();
    const tracking = {
      ...alice,
      onChange: (event: { id: string; action: string; entity: string; audience?: unknown }) => {
        if (event.entity === "task" && event.action === "reminder") audiences.set(event.id, event.audience);
      },
    };
    const tracked = await createTask(alice, {
      boardId: board.id,
      title: "Tracked audience",
      dueAt: "2026-12-22T10:00:00.000Z",
      remindOffset: 0,
      assigneeId: uid(bob.userId),
    });
    await fireDueReminders(tracking, now);
    expect(audiences.get(tracked.id)).toEqual({ userIds: [uid(bob.userId)] });
  });

  it("snapshots the assignee username in a duplicate's task.created activity", async () => {
    const alice = await createTestCtx({ actor: "alice" });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob" });
    const board = await createBoard(alice, { name: "Duplicate snapshot" });
    const original = await createTask(alice, {
      boardId: board.id,
      title: "Original",
      assigneeId: bob.userId,
    });
    const copy = await duplicateTask(alice, original.id);
    await alice.server
      .update(schema.users)
      .set({ username: "robert" })
      .where(eq(schema.users.id, uid(bob.userId)));
    const entries = await listActivity(alice, { taskId: copy.task.id, limit: 10 });
    expect(entries.find((entry) => entry.action === "task.created")?.details).toMatchObject({
      assigneeId: bob.userId,
      assignee: { id: bob.userId, username: "bob" },
    });
  });

  it("routes questions to the enabled assignee, then the agent's owner, then the installation owner", async () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const owner = await createTestCtx({ db: testDb(alice), actor: "owner", role: "owner", now: () => now });
    const agent = { ...alice, actor: "token:bot", role: null };
    const board = await createBoard(alice, { name: "Questions" });

    const onBob = await createTask(alice, { boardId: board.id, title: "Bob's", assigneeId: uid(bob.userId) });
    const q1 = await createComment(agent, onBob.id, "Which one?", { needsAnswer: true });
    expect((await homeTaskGroups(bob, now)).needsYou.map((q) => q.comment.id)).toEqual([q1.id]);
    expect((await homeTaskGroups(alice, now)).needsYou).toEqual([]);
    expect((await homeTaskGroups(owner, now)).needsYou).toEqual([]);
    expect((await getTask(bob, onBob.id))?.needsYou).toBe(true);
    expect((await getTask(alice, onBob.id))?.needsYou).toBe(false);
    expect((await listTasks(alice, { needsYou: true })).tasks.map((t) => t.id)).not.toContain(onBob.id);
    expect((await listTasks(agent, { needsYou: true })).tasks.map((t) => t.id)).toContain(onBob.id);
    expect((await activityUnseenCounts(bob)).questions).toBe(1);
    expect((await activityUnseenCounts(alice)).questions).toBe(0);

    // Anyone may answer, closing it for everyone.
    await createComment(carol, onBob.id, "The blue one");
    expect((await homeTaskGroups(bob, now)).needsYou).toEqual([]);
    expect((await getTask(bob, onBob.id))?.needsYou).toBe(false);
    expect((await listTasks(agent, { answered: true })).tasks.map((t) => t.id)).toContain(onBob.id);

    // Disabled assignee falls back to the agent's owner.
    const onDisabled = await createTask(alice, {
      boardId: board.id,
      title: "Off",
      assigneeId: uid(bob.userId),
    });
    await setDisabled(testDb(alice), uid(bob.userId), true);
    const q2 = await createComment(agent, onDisabled.id, "Still?", { needsAnswer: true });
    expect((await homeTaskGroups(alice, now)).needsYou.map((q) => q.comment.id)).toEqual([q2.id]);
    expect((await homeTaskGroups(owner, now)).needsYou).toEqual([]);
    expect((await homeTaskGroups(bob, now)).needsYou).toEqual([]);

    // Turned-off owner falls back to the installation owner.
    await setDisabled(testDb(alice), uid(alice.userId), true);
    const q3 = await createComment(agent, onDisabled.id, "Anyone?", { needsAnswer: true });
    expect((await homeTaskGroups(owner, now)).needsYou.map((q) => q.comment.id)).toEqual([q3.id]);
    expect((await homeTaskGroups(alice, now)).needsYou).toEqual([]);
    await createComment(carol, onDisabled.id, "Answered by anyone");
    expect((await homeTaskGroups(owner, now)).needsYou).toEqual([]);
    await setDisabled(testDb(alice), uid(alice.userId), false);
    await setDisabled(testDb(alice), uid(bob.userId), false);

    // Unassigned goes to the author's account.
    const unassigned = await createTask(alice, { boardId: board.id, title: "Shared" });
    const q4 = await createComment(agent, unassigned.id, "Who?", { needsAnswer: true });
    expect((await homeTaskGroups(alice, now)).needsYou.map((q) => q.comment.id)).toEqual([q4.id]);
    expect((await homeTaskGroups(bob, now)).needsYou).toEqual([]);
    expect((await activityUnseenCounts(alice)).questions).toBe(1);
    await createComment(bob, unassigned.id, "Me.");
    expect((await homeTaskGroups(alice, now)).needsYou).toEqual([]);
  });

  it("keeps Home groups, side counts and per-person filters in agreement", async () => {
    let now = new Date("2026-12-22T09:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const owner = await createTestCtx({ db: testDb(alice), actor: "owner", role: "owner", now: () => now });
    const board = await createBoard(alice, { name: "Agreement" });
    const today = "2026-12-22T12:00:00.000Z";
    const a = await createTask(alice, {
      boardId: board.id,
      title: "Alice task",
      assigneeId: uid(alice.userId),
      dueAt: "2026-12-22",
    });
    const b = await createTask(alice, {
      boardId: board.id,
      title: "Bob task",
      assigneeId: uid(bob.userId),
      dueAt: "2026-12-22",
    });
    const u = await createTask(alice, { boardId: board.id, title: "Shared", dueAt: "2026-12-22" });
    const reminderForBob = await createTask(alice, {
      boardId: board.id,
      title: "Bob reminder",
      assigneeId: uid(bob.userId),
      dueAt: today,
      remindOffset: 0,
    });
    const reminderForAlice = await createTask(alice, {
      boardId: board.id,
      title: "Alice reminder",
      dueAt: today,
      remindOffset: 0,
    });
    await createComment({ ...alice, actor: "token:bot", role: null }, b.id, "Question?", {
      needsAnswer: true,
    });
    const notice = await createTask(bob, {
      boardId: board.id,
      title: "For Alice",
      assigneeId: uid(alice.userId),
    });
    now = new Date(today);
    await fireDueReminders(alice, now);

    const aliceHome = await homeTaskGroups(alice, now);
    const bobHome = await homeTaskGroups(bob, now);
    expect(aliceHome.today.map((t) => t.id).sort()).toEqual([a.id, u.id, reminderForAlice.id].sort());
    expect(bobHome.today.map((t) => t.id).sort()).toEqual(
      [b.id, u.id, reminderForAlice.id, reminderForBob.id].sort(),
    );
    expect(aliceHome.assignedToYou.map((t) => t.id)).toEqual([notice.id]);
    expect(bobHome.assignedToYou.map((t) => t.id).sort()).toEqual([b.id, reminderForBob.id].sort());
    expect(aliceHome.reminders.map((t) => t.id)).toEqual([reminderForAlice.id]);
    expect(bobHome.reminders.map((t) => t.id)).toEqual([reminderForBob.id]);
    expect(aliceHome.needsYou).toEqual([]);
    expect(bobHome.needsYou.map((q) => q.task.id)).toEqual([b.id]);
    expect(aliceHome.counts.assignedToYou).toBe(1);
    expect(bobHome.counts.assignedToYou).toBe(2);

    const aliceCounts = await activityUnseenCounts(alice);
    const bobCounts = await activityUnseenCounts(bob);
    expect(aliceCounts.assignments).toBe(1);
    expect(aliceCounts.reminders).toBe(1);
    expect(aliceCounts.questions).toBe(0);
    expect(bobCounts.assignments).toBe(2);
    expect(bobCounts.reminders).toBe(1);
    expect(bobCounts.questions).toBe(1);
    expect(uid(owner.userId)).toBeTruthy();
    expect(
      (await listTasks(bob, { assigneeId: "me", status: "open" })).tasks.map((t) => t.id).sort(),
    ).toEqual([b.id, reminderForBob.id].sort());
    expect(
      (await listTasks(bob, { assigneeId: "unassigned", status: "open" })).tasks.map((t) => t.id).sort(),
    ).toEqual([u.id, reminderForAlice.id].sort());
  });

  it("shows my own agent's change on somebody else's task to me, not to a third person", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const agentAlice = { ...alice, actor: "token:claude", role: null };
    const board = await createBoard(alice, { name: "Own agent" });
    const task = await createTask(alice, {
      boardId: board.id,
      title: "Bob's work",
      assigneeId: bob.userId,
    });
    now = new Date("2026-12-22T10:01:00.000Z");
    await updateTask(agentAlice, task.id, { priority: "high" });

    expect((await getAgentChanges(alice)).entries.map((entry) => entry.task.id)).toEqual([task.id]);
    expect((await getAgentChanges(bob)).entries.map((entry) => entry.task.id)).toEqual([task.id]);
    expect((await getAgentChanges(carol)).entries).toEqual([]);
    expect((await getTask(alice, task.id))?.agentChanged).toBe(true);
    expect((await getTask(carol, task.id))?.agentChanged).toBe(false);
    expect((await activityUnseenCounts(carol)).agentChanges).toBe(0);
  });

  it("shows an unassigned subtask's agent change to a third person under someone else's main task", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alice = await createTestCtx({ actor: "alice", now: () => now });
    const bob = await createTestCtx({ db: testDb(alice), actor: "bob", now: () => now });
    const carol = await createTestCtx({ db: testDb(alice), actor: "carol", now: () => now });
    const agentAlice = { ...alice, actor: "token:claude", role: null };
    const board = await createBoard(alice, { name: "Unassigned child" });
    const main = await createTask(alice, {
      boardId: board.id,
      title: "Bob's main",
      assigneeId: uid(bob.userId),
    });
    const child = await createTask(alice, {
      boardId: board.id,
      title: "Unassigned child",
      parentTaskId: main.id,
    });
    now = new Date("2026-12-22T10:01:00.000Z");
    await updateTask(agentAlice, child.id, { priority: "high" });

    expect((await getAgentChanges(carol)).entries.map((entry) => entry.task.id)).toEqual([main.id]);
    expect((await getTask(carol, child.id))?.agentChanged).toBe(true);
    expect((await activityUnseenCounts(carol)).agentChanges).toBe(1);
  });

  it("filters agent changes by assignee and keeps each person's own agents visible", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair", now: () => now });
    const agentAlex = { ...alex, actor: "token:claude", role: null };
    const agentBlair = { ...blair, actor: "token:codex", role: null };
    const board = await createBoard(alex, { name: "Agent tasks" });
    const blairTask = await createTask(alex, {
      boardId: board.id,
      title: "Blair's",
      assigneeId: blair.userId,
    });
    const shared = await createTask(alex, { boardId: board.id, title: "Unassigned" });
    const alexTask = await createTask(alex, {
      boardId: board.id,
      title: "Alex's",
      assigneeId: alex.userId,
    });

    now = new Date("2026-12-22T10:01:00.000Z");
    await updateTask(agentBlair, blairTask.id, { priority: "high" });
    expect((await getAgentChanges(blair)).entries.map((e) => e.task.id)).toEqual([blairTask.id]);
    expect((await getAgentChanges(alex)).entries).toEqual([]);
    expect((await getTask(alex, blairTask.id))?.agentChanged).toBe(false);
    expect((await getTask(blair, blairTask.id))?.agentChanged).toBe(true);

    now = new Date("2026-12-22T10:02:00.000Z");
    await updateTask(agentBlair, shared.id, { priority: "low" });
    expect((await getAgentChanges(alex)).entries.map((e) => e.task.id)).toEqual([shared.id]);
    expect((await getAgentChanges(blair)).entries.map((e) => e.task.id).sort()).toEqual(
      [blairTask.id, shared.id].sort(),
    );

    now = new Date("2026-12-22T10:03:00.000Z");
    await updateTask(agentAlex, alexTask.id, { priority: "normal" });
    expect((await getAgentChanges(alex)).entries.map((e) => e.task.id).sort()).toEqual(
      [shared.id, alexTask.id].sort(),
    );
    expect((await activityUnseenCounts(alex)).agentChanges).toBe(2);
    expect((await activityUnseenCounts(blair)).agentChanges).toBe(2);
  });
});
