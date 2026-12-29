import { tasks as tasksTable } from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  activityUnseenCounts,
  archiveBoard,
  boardCards,
  bulkUpdateTasks,
  completeTask,
  confirmReminders,
  countComments,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  deleteProperty,
  deleteTask,
  dueColumns,
  duplicateTask,
  findTaskByIdentifier,
  fireDueReminders,
  getSettings,
  getTask,
  homeTaskGroups,
  listActivity,
  listBoards,
  listComments,
  listProperties,
  listStages,
  listSubtasks,
  listTasks,
  listTrash,
  logActivity,
  moveTask,
  readableTaskProperties,
  reopenTask,
  reorderTasks,
  requireBoard,
  restoreTask,
  ServiceError,
  setDefaultBoard,
  setTaskLabels,
  taskBreadcrumb,
  taskDescendantIds,
  taskTree,
  undoBatch,
  updateBoard,
  updateProperty,
  updateTask,
} from "../index";
import { createTestCtx, testDb } from "../testing";
import type { TaskPatch, TaskPatchExpected } from "./tasks";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

async function expectError(fn: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("task identifiers and boards", () => {
  it("never reuses numbers, resolves identifiers case-insensitively, and keeps retired keys", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Website" });
    expect(board.key).toBe("WEB");
    expect(board.stages.map((s) => s.name)).toEqual(["Backlog", "Doing", "Done"]);

    const first = await createTask(ctx, { boardId: board.id, title: "One" });
    const second = await createTask(ctx, { boardId: board.id, title: "Two" });
    expect(first.identifier).toBe("WEB-1");
    expect(second.identifier).toBe("WEB-2");

    await deleteTask(ctx, second.id);
    const third = await createTask(ctx, { boardId: board.id, title: "Three" });
    expect(third.identifier).toBe("WEB-3");
    expect(third.number).toBe(3);

    expect((await getTask(ctx, "web-3"))?.id).toBe(third.id);
    expect((await getTask(ctx, "WEB3"))?.id).toBe(third.id);
    expect((await getTask(ctx, "web 3"))?.id).toBe(third.id);
    expect((await findTaskByIdentifier(ctx, "web-001"))?.id).toBe(first.id);

    await updateBoard(ctx, board.id, { key: "SITE" });
    expect((await createTask(ctx, { boardId: board.id })).identifier).toBe("SITE-4");
    // The old key is retired by this board, so its identifiers still resolve to this board's tasks.
    expect((await getTask(ctx, "WEB-1"))?.id).toBe(first.id);

    // Another board can neither take the retired key nor the current key.
    await expectError(async () => await createBoard(ctx, { name: "Other", key: "WEB" }), "conflict");
    await expectError(async () => await createBoard(ctx, { name: "Other", key: "SITE" }), "conflict");
    const suggested = await createBoard(ctx, { name: "Website" });
    expect(suggested.key).toBe("WEB2");
  });

  it("resolves old identifiers after a board move and prefers current tasks over old ones", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha old" });
    const beta = await createBoard(ctx, { name: "Beta old" });
    const task = await createTask(ctx, { boardId: alpha.id, title: "Moved" });
    const oldIdentifier = task.identifier;
    await moveTask(ctx, task.id, { boardId: beta.id });

    expect((await getTask(ctx, oldIdentifier))?.id).toBe(task.id);
    expect((await findTaskByIdentifier(ctx, oldIdentifier))?.id).toBe(task.id);
    expect((await updateTask(ctx, oldIdentifier, { title: "Updated via old id" })).id).toBe(task.id);

    const current = await createTask(ctx, { boardId: alpha.id, title: "Current" });
    await ctx.ws.update(tasksTable).set({ number: 1 }).where(eq(tasksTable.id, current.id));
    expect((await getTask(ctx, oldIdentifier))?.id).toBe(current.id);
    expect((await findTaskByIdentifier(ctx, oldIdentifier))?.id).toBe(current.id);

    await deleteTask(ctx, current.id);
    expect(await getTask(ctx, oldIdentifier)).toBeNull();
    expect(await findTaskByIdentifier(ctx, oldIdentifier)).toBeNull();
  });

  it("lists boards in manual order, excludes archived unless asked, and keeps exactly one default", async () => {
    const ctx = await createTestCtx();
    const work = await createBoard(ctx, { name: "Work" });
    const home = await createBoard(ctx, { name: "Home" });
    expect(work.isDefault).toBe(true);
    expect(home.isDefault).toBe(false);

    await updateBoard(ctx, home.id, { starred: true });
    expect((await listBoards(ctx)).map((b) => b.id)).toEqual([home.id, work.id]);

    await archiveBoard(ctx, home.id, true);
    expect((await listBoards(ctx)).map((b) => b.id)).toEqual([work.id]);
    expect((await listBoards(ctx, { includeArchived: true })).map((b) => b.id)).toEqual([home.id, work.id]);

    await expectError(async () => await setDefaultBoard(ctx, home.id), "invalid");
    await archiveBoard(ctx, home.id, false);
    await setDefaultBoard(ctx, home.id);
    const boards = await listBoards(ctx, { includeArchived: true });
    expect(boards.filter((b) => b.isDefault).map((b) => b.id)).toEqual([home.id]);
    await expectError(async () => await requireBoard(ctx, "missing"), "not_found");
  });
});

describe("tasks", () => {
  it("positions moves before/after neighbours and reorders a list", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Alpha" });
    const stage = must(board.stages[0]);
    const first = await createTask(ctx, { boardId: board.id, title: "First" });
    const second = await createTask(ctx, { boardId: board.id, title: "Second" });
    const third = await createTask(ctx, { boardId: board.id, title: "Third" });
    const order = async () => must((await boardCards(ctx, board.id)).columns[0]).tasks.map((t) => t.title);

    await moveTask(ctx, third.id, { beforeId: first.id });
    expect(await order()).toEqual(["Third", "First", "Second"]);

    await moveTask(ctx, first.id, { afterId: second.id });
    expect(await order()).toEqual(["Third", "Second", "First"]);

    await reorderTasks(ctx, [first.id, second.id, third.id], { stageId: stage.id });
    expect(await order()).toEqual(["First", "Second", "Third"]);

    await expectError(
      async () => await moveTask(ctx, first.id, { beforeId: second.id, afterId: third.id }),
      "invalid",
    );
  });

  it("moves a task and its descendants to another board with fresh numbers", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const label = await createLabel(ctx, alpha.id, { name: "Old board" });
    const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = await createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: parent.id });
    await setTaskLabels(ctx, parent.id, [label.id]);
    expect(child.boardId).toBe(alpha.id);
    expect(child.stageId).toBeNull();
    expect(child.identifier).toBe("ALP-2");

    const moved = await moveTask(ctx, parent.id, { boardId: beta.id });
    expect(moved.boardId).toBe(beta.id);
    expect(moved.identifier).toBe("BET-1");
    expect(moved.stageId).toBe(must(beta.stages[0]).id);
    expect(moved.labels).toEqual([]);

    const movedChild = must(await getTask(ctx, child.id));
    expect(movedChild.boardId).toBe(beta.id);
    expect(movedChild.identifier).toBe("BET-2");
    expect(movedChild.stageId).toBeNull();
    expect((await findTaskByIdentifier(ctx, "ALP-1"))?.id).toBe(parent.id);
    expect((await findTaskByIdentifier(ctx, "BET-1"))?.id).toBe(parent.id);

    const nextOnAlpha = await createTask(ctx, { boardId: alpha.id });
    expect(nextOnAlpha.identifier).toBe("ALP-3");
  });

  it("duplicates a subtree open with labels and places it after the original", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Ops" });
    const label = await createLabel(ctx, board.id, { name: "Urgent", color: "#f00" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent", priority: "high" });
    const child = await createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    await setTaskLabels(ctx, parent.id, [label.id]);
    await completeTask(ctx, parent.id);
    expect((await getTask(ctx, parent.id))?.status).toBe("done");

    const copy = await duplicateTask(ctx, parent.id);
    expect(copy.subtasks).toBe(1);
    expect(copy.task.status).toBe("open");
    expect(copy.task.completedAt).toBeNull();
    expect(copy.task.priority).toBe("high");
    expect(copy.task.labels.map((l) => l.name)).toEqual(["Urgent"]);
    expect(copy.task.identifier).toBe("OPS-3");
    const copiedChild = must((await listSubtasks(ctx, copy.task.id))[0]);
    expect(copiedChild.title).toBe("Child");
    expect(copiedChild.status).toBe("open");
    expect(copiedChild.identifier).toBe("OPS-4");
    expect(child.id).not.toBe(copiedChild.id);
  });

  it("copies an overdue reminder as already fired and seen", async () => {
    const ctx = await createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-17T12:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Copy" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Overdue",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    const copy = (await duplicateTask(ctx, task.id)).task;
    expect(copy.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect(copy.reminderSeenAt).toBe("2026-10-17T12:00:00.000Z");
  });

  it("returns subtask progress, tree, breadcrumb and descendant ids", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Tree" });
    const root = await createTask(ctx, { boardId: board.id, title: "Root" });
    const child = await createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: root.id });
    const grandchild = await createTask(ctx, {
      boardId: board.id,
      title: "Grandchild",
      parentTaskId: child.id,
    });
    await completeTask(ctx, grandchild.id);

    expect((await taskDescendantIds(ctx, root.id)).sort()).toEqual([child.id, grandchild.id].sort());
    const subtasks = await listSubtasks(ctx, root.id);
    expect(subtasks[0]?.progress).toEqual({ done: 1, total: 1 });
    const tree = await taskTree(ctx, root.id);
    expect(tree[0]?.subtasks[0]?.title).toBe("Grandchild");
    expect(tree[0]?.subtasks[0]?.status).toBe("done");
    expect((await taskBreadcrumb(ctx, grandchild.id)).map((b) => b.title)).toEqual(["Root", "Child"]);
    const rootDto = must(await getTask(ctx, root.id));
    expect(rootDto.progress).toEqual({ done: 1, total: 2 });
  });

  it("soft deletes and restores a task subtree with comments", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Trashy" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const child = await createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    await createComment(ctx, parent.id, "Remember this");

    await deleteTask(ctx, parent.id);
    expect(await getTask(ctx, parent.id)).toBeNull();
    expect(await getTask(ctx, child.id)).toBeNull();
    const trash = await listTrash(ctx);
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatchObject({ type: "task", id: parent.id, label: "Parent" });

    await restoreTask(ctx, parent.id);
    expect((await getTask(ctx, parent.id))?.title).toBe("Parent");
    expect((await getTask(ctx, child.id))?.title).toBe("Child");
    expect(await countComments(ctx, parent.id)).toBe(1);
    expect((await listTrash(ctx)).total).toBe(0);
  });

  it("filters lists by due day, literal text, label and parent", async () => {
    const ctx = await createTestCtx({ tz: "Asia/Karachi" });
    const board = await createBoard(ctx, { name: "Filters" });
    const label = await createLabel(ctx, board.id, { name: "Red" });
    const main = await createTask(ctx, {
      boardId: board.id,
      title: "50% off_x",
      notes: "notes",
      dueAt: "2026-10-17",
      priority: "high",
    });
    await setTaskLabels(ctx, main.id, [label.id]);
    const timed = await createTask(ctx, {
      boardId: board.id,
      title: "Timed",
      dueAt: "2026-10-16T20:00:00Z",
    });
    const undated = await createTask(ctx, { boardId: board.id, title: "No date" });
    const child = await createTask(ctx, {
      boardId: board.id,
      title: "Child",
      parentTaskId: main.id,
      dueAt: "2026-10-17",
    });

    const day = await listTasks(ctx, {
      boardId: board.id,
      status: "open",
      dueFrom: "2026-10-17",
      dueTo: "2026-10-17",
    });
    expect(day.tasks.map((t) => t.id).sort()).toEqual([main.id, timed.id, child.id].sort());
    expect(day.total).toBe(3);

    expect((await listTasks(ctx, { q: "50% off_x" })).tasks.map((t) => t.id)).toEqual([main.id]);
    expect((await listTasks(ctx, { q: "%" })).tasks.map((t) => t.id)).toEqual([main.id]);
    expect((await listTasks(ctx, { labelId: label.id })).tasks.map((t) => t.id)).toEqual([main.id]);
    expect((await listTasks(ctx, { parentTaskId: null, boardId: board.id })).total).toBe(3);
    expect((await listTasks(ctx, { parentTaskId: main.id })).tasks.map((t) => t.id)).toEqual([child.id]);
    expect((await listTasks(ctx, { boardId: board.id }, { limit: 2, offset: 1 })).total).toBe(4);
    expect((await listTasks(ctx, { boardId: board.id, q: "No date" })).tasks[0]?.id).toBe(undated.id);
    await expectError(
      async () => await listTasks(ctx, { boardId: board.id, dueFrom: "0000-01-01" }),
      "invalid",
    );
  });

  it("lists tasks without a date newest first, in full pages however many dated ones there are", async () => {
    let now = new Date("2026-03-02T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Undated" });
    for (let i = 0; i < 5; i += 1) {
      now = new Date(now.getTime() + 1000);
      await createTask(ctx, { boardId: board.id, title: `Undated ${i}` });
      await createTask(ctx, { boardId: board.id, title: `Day ${i}`, dueAt: "2026-03-05" });
      await createTask(ctx, { boardId: board.id, title: `Time ${i}`, dueAt: "2026-03-05T10:00:00Z" });
    }
    const page = async (noDate: boolean, offset: number) => {
      const { tasks, total } = await listTasks(ctx, { noDate }, { limit: 3, offset });
      return { titles: tasks.map((task) => task.title), total };
    };
    expect(await page(true, 0)).toEqual({ titles: ["Undated 4", "Undated 3", "Undated 2"], total: 5 });
    expect(await page(true, 3)).toEqual({ titles: ["Undated 1", "Undated 0"], total: 5 });
    expect((await page(false, 0)).total).toBe(10);
    expect((await listTasks(ctx, { noDate: true, q: "undated 3" })).total).toBe(1);

    for (const range of [{ dueFrom: "2026-03-05" }, { dueTo: "2026-03-05" }]) {
      await expect(listTasks(ctx, { noDate: true, ...range })).rejects.toMatchObject({ code: "invalid" });
      expect((await listTasks(ctx, { noDate: false, ...range })).total).toBe(10);
    }
    // A chosen sort comes first; newest first only settles what it leaves equal.
    await createProperty(ctx, board.id, { name: "Size", type: "number" });
    const { tasks: undated } = await listTasks(ctx, { noDate: true });
    await updateTask(ctx, undated[4]?.id ?? "", { properties: { Size: 1 } });
    await updateTask(ctx, undated[2]?.id ?? "", { properties: { Size: 2 } });
    const sorted = await listTasks(ctx, { noDate: true, boardId: board.id, sortByProperty: "Size" });
    expect(sorted.tasks.map((task) => task.title)).toEqual([0, 2, 4, 3, 1].map((i) => `Undated ${i}`));
  });

  it("searches titles and notes case-insensitively and treats % _ and backslash literally", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Search" });
    const mixed = await createTask(ctx, { boardId: board.id, title: "MiXeD CaSe", notes: "Hidden Needle" });
    const percent = await createTask(ctx, { boardId: board.id, title: "100% pure" });
    const noPercent = await createTask(ctx, { boardId: board.id, title: "100 pure" });
    const underscore = await createTask(ctx, { boardId: board.id, title: "snake_case" });
    const noUnderscore = await createTask(ctx, { boardId: board.id, title: "snakeXcase" });
    const backslash = await createTask(ctx, { boardId: board.id, title: "path\\name" });
    const noBackslash = await createTask(ctx, { boardId: board.id, title: "pathXname" });
    const search = async (q: string) =>
      (await listTasks(ctx, { boardId: board.id, q })).tasks.map((task) => task.id);

    expect(await search("MIXED case")).toEqual([mixed.id]);
    expect(await search("hidden NEEDLE")).toEqual([mixed.id]);
    expect(await search("100%")).toEqual([percent.id]);
    expect(await search("snake_case")).toEqual([underscore.id]);
    expect(await search("path\\name")).toEqual([backslash.id]);
    expect(await search("%")).toEqual([percent.id]);
    expect(await search("_")).toEqual([underscore.id]);
    expect(await search("\\")).toEqual([backslash.id]);
    expect([noPercent.id, noUnderscore.id, noBackslash.id]).not.toContain(percent.id);
  });

  it("resolves KEY-N task ids before cycle checks, neighbour lookups and reopen", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Keys" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const child = await createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    const sibling = await createTask(ctx, { boardId: board.id, title: "Sibling" });
    const order = async () => must((await boardCards(ctx, board.id)).columns[0]).tasks.map((t) => t.title);

    await expectError(
      async () => await moveTask(ctx, parent.id, { parentTaskId: parent.identifier }),
      "invalid",
    );
    await expectError(
      async () => await moveTask(ctx, parent.id, { parentTaskId: child.identifier }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, parent.id, { parentTaskId: parent.identifier }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, parent.id, { parentTaskId: child.identifier }),
      "invalid",
    );

    // The same parent given as KEY-N is not a move.
    expect((await updateTask(ctx, child.id, { parentTaskId: parent.identifier })).parentTaskId).toBe(
      parent.id,
    );

    expect(await order()).toEqual(["Parent", "Sibling"]);
    await moveTask(ctx, sibling.id, { beforeId: parent.identifier });
    expect(await order()).toEqual(["Sibling", "Parent"]);
    await moveTask(ctx, sibling.id, { afterId: parent.identifier });
    expect(await order()).toEqual(["Parent", "Sibling"]);

    await completeTask(ctx, parent.id);
    const reopened = await reopenTask(ctx, parent.identifier, [child.identifier]);
    expect(reopened.map((t) => t.id).sort()).toEqual([parent.id, child.id].sort());
    expect((await getTask(ctx, parent.id))?.status).toBe("open");
    expect((await getTask(ctx, child.id))?.status).toBe("open");
  });

  it("archives the default board, falls back to another default, and refuses moving tasks into archived boards", async () => {
    const ctx = await createTestCtx();
    const main = await createBoard(ctx, { name: "Main" });
    const archived = await createBoard(ctx, { name: "Archive" });
    expect(main.isDefault).toBe(true);

    await archiveBoard(ctx, main.id, true);
    expect((await listBoards(ctx)).map((b) => b.id)).toEqual([archived.id]);
    expect((await listBoards(ctx)).find((b) => b.id === archived.id)?.isDefault).toBe(true);
    expect((await listBoards(ctx, { includeArchived: true })).map((b) => b.id).sort()).toEqual(
      [archived.id, main.id].sort(),
    );
    await expectError(async () => await createTask(ctx, { boardId: main.id, title: "Nope" }), "invalid");

    const task = await createTask(ctx, { boardId: archived.id, title: "Move me" });
    await expectError(async () => await moveTask(ctx, task.id, { boardId: main.id }), "invalid");
    await expectError(async () => await updateTask(ctx, task.id, { boardId: main.id }), "invalid");
    await archiveBoard(ctx, main.id, false);
    expect(main.isDefault).toBe(true);
  });

  it("groups board cards by stage order with full per-stage counts", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Kanban" });
    const [, doing] = board.stages;
    await createTask(ctx, { boardId: board.id, title: "A" });
    await createTask(ctx, { boardId: board.id, title: "B" });
    await createTask(ctx, { boardId: board.id, title: "C", stageId: must(doing).id });

    const cards = await boardCards(ctx, board.id, { status: "open", limit: 1 });
    expect(cards.columns.map((c) => c.name)).toEqual(["Backlog", "Doing", "Done"]);
    expect(cards.columns[0]?.count).toBe(2);
    expect(cards.columns[0]?.tasks.map((t) => t.title)).toEqual(["A"]);
    expect(cards.columns[1]?.count).toBe(1);
    expect(cards.columns[1]?.tasks.map((t) => t.title)).toEqual(["C"]);
    expect(cards.columns[2]?.count).toBe(0);

    const first = cards.columns[0]?.tasks[0];
    expect(first?.title).toBe("A");
    if (first) {
      await updateTask(ctx, first.id, { title: "A2" });
      expect((await getTask(ctx, first.id))?.title).toBe("A2");
    }
  });

  it("guards text updates with expected values and reports stale writes without side effects", async () => {
    const events: unknown[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const board = await createBoard(ctx, { name: "Conflicts" });
    const task = await createTask(ctx, { boardId: board.id, title: "Before", notes: "Old notes" });

    const updated = await updateTask(ctx, task.id, { title: "After", expected: { title: "Before" } });
    expect(updated.title).toBe("After");
    expect(updated.notes).toBe("Old notes");

    const eventsBefore = events.length;
    const activityBefore = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;
    let stale: ServiceError | undefined;
    try {
      await updateTask(ctx, task.id, { title: "Mine", notes: "Mine", expected: { title: "Before" } });
    } catch (err) {
      stale = err as ServiceError;
    }
    expect(stale).toBeInstanceOf(ServiceError);
    expect(stale?.code).toBe("stale_write");
    expect(stale?.details?.task).toMatchObject({ id: task.id, title: "After", notes: "Old notes" });
    expect(await getTask(ctx, task.id)).toMatchObject({ title: "After", notes: "Old notes" });
    expect(events.length).toBe(eventsBefore);
    const activity = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(activity.length).toBe(activityBefore);
    expect(JSON.stringify(activity)).not.toContain("expected");

    // The stored value already equals the value being saved, so this is not a conflict.
    const same = await updateTask(ctx, task.id, { title: "After", expected: { title: "Before" } });
    expect(same.title).toBe("After");

    // null and "" are equal for notes and title.
    const noteless = await createTask(ctx, { boardId: board.id, title: "Notes" });
    const empty = await updateTask(ctx, noteless.id, {
      notes: "Fresh notes",
      expected: { notes: "" },
    });
    expect(empty.notes).toBe("Fresh notes");
    const untitled = await createTask(ctx, { boardId: board.id, title: null });
    const named = await updateTask(ctx, untitled.id, { title: "Named", expected: { title: "" } });
    expect(named.title).toBe("Named");

    // Omitting expected keeps the old behaviour.
    const unguarded = await updateTask(ctx, task.id, { notes: "Unguarded" });
    expect(unguarded.notes).toBe("Unguarded");
  });

  it("changes a task only while every field is what the change started from", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Guarded" });
    const other = await createBoard(ctx, { name: "Other" });
    const [stages, bug, later] = [
      await listStages(ctx, board.id),
      await createLabel(ctx, board.id, { name: "Bug" }),
      await createLabel(ctx, board.id, { name: "Later" }),
    ];
    const [first, second, third] = stages.map(({ id }) => id);
    const made = {
      title: "Alpha",
      priority: "high" as const,
      dueAt: "2026-12-30T09:30",
      recurrence: "weekly",
      stageId: first,
      labelIds: [bug.id],
    };
    // What the edit started from, what somebody changed since, and what the edit wants.
    const cases: [keyof TaskPatchExpected, unknown, TaskPatch, unknown][] = [
      ["title", "Alpha", { title: "Theirs" }, "Mine"],
      ["priority", "high", { priority: "low" }, "normal"],
      ["dueAt", made.dueAt, { dueAt: "2027-01-05" }, "2027-02-01"],
      ["remindOffset", null, { remindOffset: 30 }, 60],
      ["recurrence", "weekly", { recurrence: "daily" }, "monthly"],
      ["stageId", first, { stageId: second }, third],
      ["boardId", board.id, { boardId: other.id }, undefined],
      ["assigneeId", null, { assigneeId: ctx.userId }, undefined],
      ["labelIds", [bug.id], { labelIds: [bug.id, later.id] }, [later.id]],
    ];
    for (const [field, started, theirs, mine] of cases) {
      const wanted = { notes: "Mine too", ...(mine === undefined ? {} : { [field]: mine }) };
      const patch = { ...wanted, expected: { [field]: started } } as TaskPatch;
      const free = await createTask(ctx, { boardId: board.id, ...made });
      expect((await updateTask(ctx, free.id, patch)).notes, field).toBe("Mine too");

      const taken = await createTask(ctx, { boardId: board.id, ...made });
      const before = await updateTask(ctx, taken.id, theirs);
      const error = { code: "stale_write", message: expect.any(String), details: { task: { id: taken.id } } };
      await expect(updateTask(ctx, taken.id, patch), field).rejects.toMatchObject(error);
      expect(await getTask(ctx, taken.id), field).toEqual(before);
      if (mine === undefined) continue;
      // Saying the same twice, such as after a lost answer, is not a conflict.
      await updateTask(ctx, taken.id, { [field]: mine });
      expect((await updateTask(ctx, taken.id, patch)).notes, field).toBe("Mine too");
    }
  });

  it("takes what a change started from in any spelling", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Guarded", key: "BRD" });
    const other = await createBoard(ctx, { name: "Other", key: "OTH" });
    const [bug, later] = [
      await createLabel(ctx, board.id, { name: "Bug" }),
      await createLabel(ctx, board.id, { name: "Later" }),
    ];
    const make = (recurrence: string) =>
      createTask(ctx, {
        boardId: board.id,
        title: "Alpha",
        dueAt: "2026-12-30",
        recurrence,
        labelIds: [bug.id, later.id],
      });
    const task = await make("every 2 weeks");
    const same: TaskPatchExpected[] = [
      ...["BRD", "brd", " Brd ", board.id, board.id.toUpperCase()].map((boardId) => ({ boardId })),
      { labelIds: [bug.id, later.id] },
      { labelIds: [later.id, bug.id] },
      { labelIds: [later.id, bug.id, later.id] },
      ...["every 2 weeks", "Every 2 Weeks", " every  2 week "].map((recurrence) => ({ recurrence })),
    ];
    for (const [index, expected] of same.entries()) {
      const notes = `Change ${index}`;
      expect((await updateTask(ctx, task.id, { notes, expected })).notes, JSON.stringify(expected)).toBe(
        notes,
      );
    }
    const [daily, weekly] = [await make("daily"), await make("weekly")];
    await updateTask(ctx, daily.id, { notes: "Mine", expected: { recurrence: "every 1 day" } });
    await updateTask(ctx, weekly.id, { notes: "Mine", expected: { recurrence: "every 1 weeks" } });

    // Another board, one that does not exist, and other values still are a conflict. The first two read alike.
    const refusal = async (expected: TaskPatchExpected) => {
      const error = await updateTask(ctx, task.id, { notes: "No", expected }).catch(
        (err: ServiceError) => err,
      );
      expect(error, JSON.stringify(expected)).toMatchObject({ code: "stale_write" });
      return JSON.stringify([(error as ServiceError).message, (error as ServiceError).details]);
    };
    expect(await refusal({ boardId: "OTH" })).toBe(await refusal({ boardId: "NOPE" }));
    await refusal({ boardId: other.id });
    await refusal({ labelIds: [bug.id, bug.id] });
    await refusal({ recurrence: "every 3 weeks" });

    // Already where the change wants it, also when that is said by key.
    const moved = await updateTask(ctx, task.id, { boardId: "oth", expected: { boardId: "brd" } });
    expect(moved.boardId).toBe(other.id);
    const again = { notes: "Moved", boardId: "Oth", expected: { boardId: "BRD" } };
    expect((await updateTask(ctx, task.id, again)).notes).toBe("Moved");
  });

  it("knows no board of another workspace by its key", async () => {
    const ctx = await createTestCtx();
    const foreign = await createTestCtx({
      db: testDb(ctx),
      workspace: { ...ctx.workspace, id: "another-workspace", slug: "another" },
    });
    await createBoard(foreign, { name: "Secret", key: "SEC" });
    const task = await createTask(ctx, { title: "Alpha" });
    const answers = ["SEC", "NOPE"].map((boardId) =>
      updateTask(ctx, task.id, { notes: "No", expected: { boardId } }).catch((err: ServiceError) => [
        err.code,
        err.message,
        err.details,
      ]),
    );
    const [theirs, missing] = await Promise.all(answers);
    expect(theirs).toEqual(missing);
    expect(theirs).toMatchObject(["stale_write", "The task was changed since", { task: { id: task.id } }]);
  });

  it("moves a task to another board together with its labels there", async () => {
    const ctx = await createTestCtx();
    const [from, to] = [await createBoard(ctx, { name: "From" }), await createBoard(ctx, { name: "To" })];
    const label = await createLabel(ctx, to.id, { name: "Bug" });
    const task = await createTask(ctx, { boardId: from.id, title: "Alpha" });
    const patch = { boardId: to.id, labelIds: [label.id] };
    expect(await updateTask(ctx, task.id, patch)).toMatchObject({
      boardId: to.id,
      labels: [{ id: label.id }],
    });
    await expect(updateTask(ctx, task.id, { title: "Beta", labelIds: ["nothing"] })).rejects.toThrow(
      "unknown label",
    );
    expect((await getTask(ctx, task.id))?.title).toBe("Alpha");
  });

  it("returns every count field as a JSON number", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Counts" });
    const dep = await createTask(ctx, { boardId: board.id, title: "Dep" });
    const parent = await createTask(ctx, {
      boardId: board.id,
      title: "Parent",
      dependsOn: [dep.id],
    });
    await createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    await completeTask(ctx, must((await listSubtasks(ctx, parent.id))[0]).id);
    const agent = { ...ctx, actor: "token:Claude" };
    await createComment(agent, parent.id, "Which?", { needsAnswer: true });
    await createComment(agent, parent.id, "Note");
    const task = must(await getTask(ctx, parent.id));
    expect(typeof task.openDependencies).toBe("number");
    expect(task.openDependencies).toBe(1);
    expect(typeof task.progress.done).toBe("number");
    expect(typeof task.progress.total).toBe("number");
    expect(task.progress).toEqual({ done: 1, total: 1 });
    expect(typeof (await listTasks(ctx, { boardId: board.id })).total).toBe("number");
    expect(typeof (await countComments(ctx, parent.id))).toBe("number");
    expect((await boardCards(ctx, board.id)).columns.every((c) => typeof c.count === "number")).toBe(true);
    expect(typeof (await listTrash(ctx)).total).toBe("number");
    const boards = await listBoards(ctx);
    expect(
      boards.every(
        (item) =>
          typeof item.stageCount === "number" &&
          typeof item.openCount === "number" &&
          typeof item.overdueCount === "number",
      ),
    ).toBe(true);
    const home = await homeTaskGroups(ctx);
    expect(Object.values(home.counts).every((n) => typeof n === "number")).toBe(true);
    const unseen = await activityUnseenCounts(ctx);
    expect(
      [unseen.count, unseen.agentChanges, unseen.questions, unseen.reminders].every(
        (n) => typeof n === "number",
      ),
    ).toBe(true);
  });

  it("returns DTO timestamps as UTC ISO strings with milliseconds", async () => {
    let now = new Date("2026-06-01T09:08:07.006Z");
    const ctx = await createTestCtx({ now: () => now });
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    const expectIso = (value: unknown) => expect(value, String(value)).toMatch(iso);
    const board = await createBoard(ctx, { name: "Timestamps" });
    expectIso(board.createdAt);
    expectIso(board.updatedAt);
    expectIso(board.stages[0]?.createdAt);
    const label = await createLabel(ctx, board.id, { name: "L" });
    expectIso(label.createdAt);
    expectIso(label.updatedAt);
    const property = await createProperty(ctx, board.id, { name: "P", type: "text" });
    expectIso(property.createdAt);
    expectIso(property.updatedAt);
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Timed",
      dueAt: "2026-06-02T10:00:00.000Z",
      remindOffset: 15,
    });
    for (const value of [task.createdAt, task.updatedAt, task.dueAt, task.remindAt]) expectIso(value);
    now = new Date("2026-06-02T09:45:00.000Z");
    await fireDueReminders(ctx, now);
    expectIso((await getTask(ctx, task.id))?.remindedAt);
    await confirmReminders(ctx, [task.id]);
    expectIso((await getTask(ctx, task.id))?.reminderSeenAt);
    const agent = { ...ctx, actor: "token:Claude" };
    const question = await createComment(agent, task.id, "Which?", { needsAnswer: true });
    await createComment(ctx, task.id, "This");
    expectIso(question.createdAt);
    expectIso(question.updatedAt);
    expectIso((await listComments(ctx, task.id)).find((c) => c.id === question.id)?.answeredAt);
    await completeTask(ctx, task.id, { at: now.toISOString() });
    expectIso((await getTask(ctx, task.id))?.completedAt);
    expectIso((await listActivity(ctx, { taskId: task.id, limit: 1 }))[0]?.at);
    await deleteTask(ctx, task.id);
    expectIso((await listTrash(ctx)).items[0]?.deletedAt);
    expectIso((await getSettings(ctx)).personal.agentSeenAt);
  });
});
describe("custom properties", () => {
  it("validates values per type, updates partially by name, and copies properties on duplicate", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Properties" });
    const text = await createProperty(ctx, board.id, { name: "Summary", type: "text" });
    const points = await createProperty(ctx, board.id, { name: "Points", type: "number" });
    const due = await createProperty(ctx, board.id, { name: "Due Day", type: "date" });
    const flag = await createProperty(ctx, board.id, { name: "Flag", type: "checkbox" });
    const link = await createProperty(ctx, board.id, { name: "Link", type: "url" });
    const area = await createProperty(ctx, board.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }, { name: "Frontend" }],
    });
    const tags = await createProperty(ctx, board.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "Alpha" }, { name: "Beta" }],
    });
    const [backend, frontend] = area.options;
    const [alpha, beta] = tags.options;
    if (!backend || !frontend || !alpha || !beta) throw new Error("options missing");

    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Typed",
      properties: {
        Summary: "Hello",
        Points: 3,
        "Due Day": "2026-12-22",
        Flag: false,
        Link: "https://example.com/x",
        Area: "Backend",
        Tags: [alpha.name],
      },
    });
    expect(task.properties).toMatchObject({
      [text.id]: "Hello",
      [points.id]: 3,
      [due.id]: "2026-12-22",
      [flag.id]: false,
      [link.id]: "https://example.com/x",
      [area.id]: backend.id,
      [tags.id]: [alpha.id],
    });

    // Only the given keys change; select accepts an option id or exact name.
    const updated = await updateTask(ctx, task.id, {
      properties: { Points: 5, Area: "Frontend" },
    });
    expect(updated.properties).toMatchObject({
      [text.id]: "Hello",
      [points.id]: 5,
      [area.id]: frontend.id,
    });

    const copy = await duplicateTask(ctx, task.id);
    expect(copy.task.properties).toEqual(updated.properties);

    const cleared = await updateTask(ctx, task.id, { properties: { Summary: null, Tags: [] } });
    expect(cleared.properties?.[text.id]).toBeUndefined();
    expect(cleared.properties?.[tags.id]).toBeUndefined();

    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Summary: "x".repeat(2001) } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Points: "five" } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Points: Number.NaN } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { "Due Day": "2026-02-31" } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Flag: "true" } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Link: "ftp://example.com" } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Area: "Nowhere" } }),
      "invalid",
    );
    await expectError(
      async () => await updateTask(ctx, task.id, { properties: { Tags: "Alpha" } }),
      "invalid",
    );
    await expectError(async () => await updateTask(ctx, task.id, { properties: { Nope: "x" } }), "invalid");
  });

  it("supports property and option names like __proto__ and constructor everywhere", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Strange names" });
    const proto = await createProperty(ctx, board.id, {
      name: "__proto__",
      type: "select",
      options: [{ name: "__proto__" }, { name: "constructor" }],
    });
    const ctor = await createProperty(ctx, board.id, { name: "constructor", type: "text" });
    const optionProto = proto.options.find((option) => option.name === "__proto__");
    if (!optionProto) throw new Error("options missing");

    const input: Record<string, unknown> = {};
    Object.defineProperty(input, "__proto__", {
      value: "__proto__",
      enumerable: true,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(input, "constructor", {
      value: "literal",
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const task = await createTask(ctx, { boardId: board.id, title: "Task", properties: input });
    expect(task.properties?.[proto.id]).toBe(optionProto.id);
    expect(task.properties?.[ctor.id]).toBe("literal");
    expect(await readableTaskProperties(ctx, board.id, task.properties ?? {})).toEqual({
      ["__proto__"]: "__proto__",
      constructor: "literal",
    });

    const update: Record<string, unknown> = {};
    Object.defineProperty(update, "__proto__", {
      value: "constructor",
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const updated = await updateTask(ctx, task.id, { properties: update });
    expect(updated.properties?.[proto.id]).toBe(
      proto.options.find((option) => option.name === "constructor")?.id,
    );
  });

  it("removes a deleted select option from task values and logs readable activity", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Option removal" });
    const area = await createProperty(ctx, board.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }, { name: "Frontend" }],
    });
    const tags = await createProperty(ctx, board.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "Alpha" }, { name: "Beta" }],
    });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Task",
      properties: { Area: "Backend", Tags: ["Alpha", "Beta"] },
    });
    const frontend = area.options.find((option) => option.name === "Frontend");
    const beta = tags.options.find((option) => option.name === "Beta");
    if (!frontend || !beta) throw new Error("options missing");

    await updateProperty(ctx, area.id, { options: [{ id: frontend.id, name: "Frontend" }] });
    await updateProperty(ctx, tags.id, { options: [{ id: beta.id, name: "Beta" }] });

    const after = must(await getTask(ctx, task.id));
    expect(after.properties?.[area.id]).toBeUndefined();
    expect(after.properties?.[tags.id]).toEqual([beta.id]);
    const activity = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(JSON.stringify(activity)).toContain('"Area":{"from":"Backend","to":null}');
    expect(JSON.stringify(activity)).toContain('"Tags":{"from":["Alpha","Beta"],"to":["Beta"]}');
  });

  it("batches option removal and property deletion with the same per-task activity and events", async () => {
    const events: { entity: string; id: string; action: string }[] = [];
    const ctx = await createTestCtx({
      onChange: (event) => events.push({ entity: event.entity, id: event.id, action: event.action }),
    });
    const board = await createBoard(ctx, { name: "Property batches" });
    const area = await createProperty(ctx, board.id, {
      name: "Area",
      type: "select",
      options: [{ name: "A" }, { name: "B" }],
    });
    const optionB = area.options.find((option) => option.name === "B");
    if (!optionB) throw new Error("option missing");
    const tasks = [];
    for (const title of ["One", "Two", "Three"]) {
      tasks.push(
        await createTask(ctx, {
          boardId: board.id,
          title,
          properties: { Area: "A" },
        }),
      );
    }
    const taskIds = tasks.map((task) => task.id);
    events.length = 0;
    await updateProperty(ctx, area.id, { options: [{ id: optionB.id, name: "B" }] });
    expect(
      events.filter((event) => event.entity === "task" && event.action === "updated").map((e) => e.id),
    ).toEqual(taskIds);
    for (const id of taskIds) {
      expect(must(await getTask(ctx, id)).properties?.[area.id]).toBeUndefined();
      const activity = await listActivity(ctx, { taskId: id, limit: 50 });
      expect(
        activity.some(
          (row) =>
            row.action === "task.updated" &&
            JSON.stringify(row.details) ===
              JSON.stringify({ changes: { properties: { Area: { from: "A", to: null } } } }),
        ),
      ).toBe(true);
    }

    for (const id of taskIds) await updateTask(ctx, id, { properties: { Area: "B" } });
    events.length = 0;
    await deleteProperty(ctx, area.id);
    expect(
      events.filter((event) => event.entity === "task" && event.action === "updated").map((e) => e.id),
    ).toEqual(taskIds);
    for (const id of taskIds) {
      expect(must(await getTask(ctx, id)).properties).toEqual({});
      const activity = await listActivity(ctx, { taskId: id, limit: 50 });
      expect(
        activity.some(
          (row) =>
            row.action === "task.updated" &&
            JSON.stringify(row.details) ===
              JSON.stringify({ changes: { properties: { Area: { from: "B", to: null } } } }),
        ),
      ).toBe(true);
    }
  });

  it("merges consecutive owner notes saves into one activity row", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const events: string[] = [];
    const ctx = await createTestCtx({
      now: () => now,
      onChange: (event) => events.push(`${event.entity}.${event.action}`),
    });
    const board = await createBoard(ctx, { name: "Notes" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task", notes: "start" });
    const tick = (ms: number) => {
      now = new Date(now.getTime() + ms);
    };
    const activityBefore = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;
    const eventsBefore = events.length;

    tick(60_000);
    await updateTask(ctx, task.id, { notes: "draft" });
    tick(60_000);
    await updateTask(ctx, task.id, { notes: "final" });
    expect(events.length - eventsBefore).toBe(2);
    let rows = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 1);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "start", to: "final" } } });

    tick(60_000);
    await updateTask(ctx, task.id, { notes: "start" });
    rows = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 1);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "start", to: "start" } } });

    tick(60_000);
    await updateTask({ ...ctx, actor: "token:Claude" }, task.id, { notes: "agent" });
    tick(60_000);
    await updateTask(ctx, task.id, { notes: "owner" });
    rows = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 3);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "agent", to: "owner" } } });

    await logActivity(ctx, {
      taskId: task.id,
      boardId: board.id,
      action: "task.updated",
      batchId: "batch-1",
      details: { changes: { notes: { from: "owner", to: "batched" } } },
    });
    tick(60_000);
    await updateTask(ctx, task.id, { notes: "typed" });
    rows = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 5);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "owner", to: "typed" } } });

    tick(11 * 60_000);
    await updateTask(ctx, task.id, { notes: "later" });
    rows = await listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 6);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "typed", to: "later" } } });
  });

  it("does not merge notes saves by two people", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair", now: () => now });
    const board = await createBoard(alex, { name: "Notes two people" });
    const task = await createTask(alex, { boardId: board.id, title: "Task", notes: "start" });
    const before = (await listActivity(alex, { taskId: task.id, limit: 50 })).length;
    const tick = (ms: number) => {
      now = new Date(now.getTime() + ms);
    };

    tick(60_000);
    await updateTask(alex, task.id, { notes: "alex draft" });
    tick(60_000);
    await updateTask(alex, task.id, { notes: "alex final" });
    tick(60_000);
    await updateTask(blair, task.id, { notes: "blair draft" });
    tick(60_000);
    await updateTask(blair, task.id, { notes: "blair final" });

    const rows = await listActivity(alex, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(before + 2);
    expect(rows[0]).toMatchObject({ actor: "blair", userId: blair.userId });
    expect(rows[0]?.details).toEqual({
      changes: { notes: { from: "alex final", to: "blair final" } },
    });
    expect(rows[1]).toMatchObject({ actor: "alex", userId: alex.userId });
  });

  it("does not merge notes saves by two people whose labels are equal", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair", now: () => now });
    const renamedBlair = { ...blair, actor: "alex", now: () => now };
    const board = await createBoard(alex, { name: "Equal labels" });
    const task = await createTask(alex, { boardId: board.id, title: "Task", notes: "start" });
    const before = (await listActivity(alex, { taskId: task.id, limit: 50 })).length;
    const tick = (ms: number) => {
      now = new Date(now.getTime() + ms);
    };

    tick(60_000);
    await updateTask(alex, task.id, { notes: "alex draft" });
    tick(60_000);
    await updateTask(renamedBlair, task.id, { notes: "other draft" });

    const rows = await listActivity(alex, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(before + 2);
    expect(rows[0]).toMatchObject({ actor: "alex", userId: blair.userId });
    expect(rows[0]?.details).toEqual({
      changes: { notes: { from: "alex draft", to: "other draft" } },
    });
    expect(rows[1]).toMatchObject({ actor: "alex", userId: alex.userId });
  });

  it("sorts tasks by every custom property type with missing values last in both directions", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Sort props" });
    const names = ["Text", "Number", "Date", "Flag", "Link", "Area", "Tags"];
    for (const name of names) {
      const type =
        name === "Number"
          ? "number"
          : name === "Date"
            ? "date"
            : name === "Flag"
              ? "checkbox"
              : name === "Link"
                ? "url"
                : name === "Area"
                  ? "select"
                  : name === "Tags"
                    ? "multi_select"
                    : "text";
      await createProperty(ctx, board.id, {
        name,
        type,
        ...(type === "select" || type === "multi_select"
          ? { options: [{ name: "C" }, { name: "A" }, { name: "B" }] }
          : {}),
      });
    }
    const t1 = await createTask(ctx, {
      boardId: board.id,
      title: "T1",
      properties: {
        Text: "beta",
        Number: 2,
        Date: "2026-01-02",
        Flag: false,
        Link: "https://b.example",
        Area: "B",
        Tags: ["C"],
      },
    });
    const t2 = await createTask(ctx, {
      boardId: board.id,
      title: "T2",
      properties: {
        Text: "Alpha",
        Number: 10,
        Date: "2026-01-10",
        Flag: true,
        Link: "https://a.example",
        Area: "A",
        Tags: ["A", "C"],
      },
    });
    const t3 = await createTask(ctx, {
      boardId: board.id,
      title: "T3",
      properties: {
        Text: "gamma",
        Number: -1,
        Date: "2025-12-31",
        Flag: false,
        Link: "https://c.example",
        Area: "C",
        Tags: ["B"],
      },
    });
    const missing = await createTask(ctx, { boardId: board.id, title: "T4" });
    const order = async (property: string, sortDir: "asc" | "desc") =>
      (await listTasks(ctx, { boardId: board.id, sortByProperty: property, sortDir })).tasks.map(
        (task) => task.id,
      );

    // Missing values sort last. Present values sort in the requested direction: text by C order,
    // numbers numerically, dates chronologically, false before true, option name, joined tag names.
    expect(await order("Text", "asc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
    expect(await order("Text", "desc")).toEqual([t3.id, t1.id, t2.id, missing.id]);
    expect(await order("Number", "asc")).toEqual([t3.id, t1.id, t2.id, missing.id]);
    expect(await order("Number", "desc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
    expect(await order("Date", "asc")).toEqual([t3.id, t1.id, t2.id, missing.id]);
    expect(await order("Date", "desc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
    expect(await order("Flag", "asc")).toEqual([t1.id, t3.id, t2.id, missing.id]);
    expect(await order("Flag", "desc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
    expect(await order("Link", "asc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
    expect(await order("Link", "desc")).toEqual([t3.id, t1.id, t2.id, missing.id]);
    expect(await order("Area", "asc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
    expect(await order("Area", "desc")).toEqual([t3.id, t1.id, t2.id, missing.id]);
    expect(await order("Tags", "asc")).toEqual([t3.id, t1.id, t2.id, missing.id]);
    expect(await order("Tags", "desc")).toEqual([t2.id, t1.id, t3.id, missing.id]);
  });

  it("orders property names and text values by byte order, not locale order", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Byte order" });
    const byteOrder = ["Zebra", "apple", "Äpfel", "éclair"];
    for (const name of byteOrder) {
      const property = await createProperty(ctx, board.id, { name, type: "text" });
      await updateProperty(ctx, property.id, { position: 0 });
    }
    expect((await listProperties(ctx, board.id)).map((item) => item.name)).toEqual(byteOrder);

    const title = await createProperty(ctx, board.id, { name: "Title", type: "text" });
    const tasks: Awaited<ReturnType<typeof createTask>>[] = [];
    for (const value of ["éclair", "apple", "Zebra", "Äpfel"]) {
      tasks.push(await createTask(ctx, { boardId: board.id, title: value, properties: { Title: value } }));
    }
    const missing = await createTask(ctx, { boardId: board.id, title: "missing" });
    expect(title.id).toBeTruthy();
    const sorted = (
      await listTasks(ctx, { boardId: board.id, sortByProperty: "Title", sortDir: "asc" })
    ).tasks.map((task) => task.id);
    expect(sorted).toEqual([
      ...byteOrder.map((value) => must(tasks.find((task) => task.title === value)).id),
      missing.id,
    ]);
  });

  it('filters number properties as numbers and text properties as strings for 1 and "1"', async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Number filter" });
    await createProperty(ctx, board.id, { name: "Points", type: "number" });
    await createProperty(ctx, board.id, { name: "Code", type: "text" });
    const one = await createTask(ctx, {
      boardId: board.id,
      title: "One",
      properties: { Points: 1, Code: "1" },
    });
    const ten = await createTask(ctx, {
      boardId: board.id,
      title: "Ten",
      properties: { Points: 10, Code: "10" },
    });
    const codeOnly = await createTask(ctx, {
      boardId: board.id,
      title: "Code only",
      properties: { Code: "1" },
    });
    const ids = async (property: string, propertyValue: string) =>
      (await listTasks(ctx, { boardId: board.id, property, propertyValue })).tasks.map((task) => task.id);

    expect(await ids("Points", "1")).toEqual([one.id]);
    expect(await ids("Points", "10")).toEqual([ten.id]);
    expect((await ids("Code", "1")).sort()).toEqual([one.id, codeOnly.id].sort());
    expect(ten.id).toBeTruthy();
  });

  it("filters a property with several choices by one of them", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Choices" });
    const options = ["Red", "Blue"].map((name) => ({ name }));
    await createProperty(ctx, board.id, { name: "Colors", type: "multi_select", options });
    const add = (title: string, Colors: string[]) =>
      createTask(ctx, { boardId: board.id, title, properties: { Colors } });
    const both = await add("Both", ["Red", "Blue"]);
    const blue = await add("Blue", ["Blue"]);
    await createTask(ctx, { boardId: board.id, title: "None" });
    const ids = async (propertyValue: string) =>
      (await listTasks(ctx, { boardId: board.id, property: "Colors", propertyValue })).tasks
        .map((task) => task.id)
        .sort();
    expect(await ids("Red")).toEqual([both.id]);
    expect(await ids("Blue")).toEqual([both.id, blue.id].sort());
    await expect(ids("Green")).rejects.toMatchObject({ code: "invalid" });
  });

  it("stores JSON-looking text property values as strings through copy, move, recurrence and undo", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const alpha = await createBoard(ctx, { name: "Alpha JSON" });
    const beta = await createBoard(ctx, { name: "Beta JSON" });
    const alphaCode = await createProperty(ctx, alpha.id, { name: "Code", type: "text" });
    const betaCode = await createProperty(ctx, beta.id, { name: "Code", type: "text" });
    const values = ["9", "true", "null", "[1]", '"q"'];
    for (const value of values) {
      const task = await createTask(ctx, {
        boardId: alpha.id,
        title: `Value ${value}`,
        dueAt: "2026-11-01",
        recurrence: "daily",
        properties: { Code: value },
      });
      expect((await getTask(ctx, task.id))?.properties).toEqual({ [alphaCode.id]: value });
      const copy = await duplicateTask(ctx, task.id);
      expect(copy.task.properties).toEqual({ [alphaCode.id]: value });
      const spawned = (await completeTask(ctx, task.id)).spawned;
      expect(spawned?.properties).toEqual({ [alphaCode.id]: value });
    }

    const moved = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moved",
      properties: { Code: "true" },
    });
    const result = await moveTask(ctx, moved.id, { boardId: beta.id });
    expect(result.properties).toEqual({ [betaCode.id]: "true" });

    const bulkTasks = [];
    for (const value of values) {
      bulkTasks.push(
        await createTask(ctx, {
          boardId: alpha.id,
          title: `Bulk ${value}`,
          properties: { Code: value },
        }),
      );
    }
    const batch = await bulkUpdateTasks(
      ctx,
      bulkTasks.map((task) => task.id),
      { boardId: beta.id },
    );
    for (const [index, value] of values.entries()) {
      expect((await getTask(ctx, must(bulkTasks[index]).id))?.properties).toEqual({ [betaCode.id]: value });
    }
    await undoBatch(ctx, must(batch.batchId));
    for (const [index, value] of values.entries()) {
      expect((await getTask(ctx, must(bulkTasks[index]).id))?.properties).toEqual({ [alphaCode.id]: value });
    }
  });

  it("rejects duplicate property names by the database lower() rule and timed values without a time", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Lower names" });
    await createProperty(ctx, board.id, { name: "İ", type: "text" });
    await expectError(
      async () => await createProperty(ctx, board.id, { name: "i", type: "text" }),
      "conflict",
    );
    expect(() => dueColumns("2026-11-02T10:30:00.000Z", false)).toThrow(/dueHasTime/);
    const task = await createTask(ctx, { boardId: board.id, title: "Due" });
    await expectError(async () => await bulkUpdateTasks(ctx, [task.id], { dueAt: "0000-01-01" }), "invalid");
  });
});
