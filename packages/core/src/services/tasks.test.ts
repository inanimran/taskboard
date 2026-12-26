import { tasks as tasksTable } from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  archiveBoard,
  boardCards,
  completeTask,
  countComments,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  createTestCtx,
  deleteTask,
  duplicateTask,
  findTaskByIdentifier,
  getTask,
  listActivity,
  listBoards,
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
  updateBoard,
  updateProperty,
  updateTask,
} from "../index";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("task identifiers and boards", () => {
  it("never reuses numbers, resolves identifiers case-insensitively, and keeps retired keys", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Website" });
    expect(board.key).toBe("WEB");
    expect(board.stages.map((s) => s.name)).toEqual(["Backlog", "Doing", "Done"]);

    const first = createTask(ctx, { boardId: board.id, title: "One" });
    const second = createTask(ctx, { boardId: board.id, title: "Two" });
    expect(first.identifier).toBe("WEB-1");
    expect(second.identifier).toBe("WEB-2");

    deleteTask(ctx, second.id);
    const third = createTask(ctx, { boardId: board.id, title: "Three" });
    expect(third.identifier).toBe("WEB-3");
    expect(third.number).toBe(3);

    expect(getTask(ctx, "web-3")?.id).toBe(third.id);
    expect(getTask(ctx, "WEB3")?.id).toBe(third.id);
    expect(getTask(ctx, "web 3")?.id).toBe(third.id);
    expect(findTaskByIdentifier(ctx, "web-001")?.id).toBe(first.id);

    updateBoard(ctx, board.id, { key: "SITE" });
    expect(createTask(ctx, { boardId: board.id }).identifier).toBe("SITE-4");
    // The old key is retired by this board, so its identifiers still resolve to this board's tasks.
    expect(getTask(ctx, "WEB-1")?.id).toBe(first.id);

    // Another board can neither take the retired key nor the current key.
    expectError(() => createBoard(ctx, { name: "Other", key: "WEB" }), "conflict");
    expectError(() => createBoard(ctx, { name: "Other", key: "SITE" }), "conflict");
    const suggested = createBoard(ctx, { name: "Website" });
    expect(suggested.key).toBe("WEB2");
  });

  it("resolves old identifiers after a board move and prefers current tasks over old ones", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha old" });
    const beta = createBoard(ctx, { name: "Beta old" });
    const task = createTask(ctx, { boardId: alpha.id, title: "Moved" });
    const oldIdentifier = task.identifier;
    moveTask(ctx, task.id, { boardId: beta.id });

    expect(getTask(ctx, oldIdentifier)?.id).toBe(task.id);
    expect(findTaskByIdentifier(ctx, oldIdentifier)?.id).toBe(task.id);
    expect(updateTask(ctx, oldIdentifier, { title: "Updated via old id" }).id).toBe(task.id);

    const current = createTask(ctx, { boardId: alpha.id, title: "Current" });
    ctx.db.update(tasksTable).set({ number: 1 }).where(eq(tasksTable.id, current.id)).run();
    expect(getTask(ctx, oldIdentifier)?.id).toBe(current.id);
    expect(findTaskByIdentifier(ctx, oldIdentifier)?.id).toBe(current.id);

    deleteTask(ctx, current.id);
    expect(getTask(ctx, oldIdentifier)).toBeNull();
    expect(findTaskByIdentifier(ctx, oldIdentifier)).toBeNull();
  });

  it("lists boards in manual order, excludes archived unless asked, and keeps exactly one default", () => {
    const ctx = createTestCtx();
    const work = createBoard(ctx, { name: "Work" });
    const home = createBoard(ctx, { name: "Home" });
    expect(work.isDefault).toBe(true);
    expect(home.isDefault).toBe(false);

    updateBoard(ctx, home.id, { starred: true });
    expect(listBoards(ctx).map((b) => b.id)).toEqual([home.id, work.id]);

    archiveBoard(ctx, home.id, true);
    expect(listBoards(ctx).map((b) => b.id)).toEqual([work.id]);
    expect(listBoards(ctx, { includeArchived: true }).map((b) => b.id)).toEqual([home.id, work.id]);

    setDefaultBoard(ctx, home.id);
    const boards = listBoards(ctx, { includeArchived: true });
    expect(boards.filter((b) => b.isDefault).map((b) => b.id)).toEqual([home.id]);
    expectError(() => requireBoard(ctx, "missing"), "not_found");
  });
});

describe("tasks", () => {
  it("positions moves before/after neighbours and reorders a list", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Alpha" });
    const stage = must(board.stages[0]);
    const first = createTask(ctx, { boardId: board.id, title: "First" });
    const second = createTask(ctx, { boardId: board.id, title: "Second" });
    const third = createTask(ctx, { boardId: board.id, title: "Third" });
    const order = () => must(boardCards(ctx, board.id).columns[0]).tasks.map((t) => t.title);

    moveTask(ctx, third.id, { beforeId: first.id });
    expect(order()).toEqual(["Third", "First", "Second"]);

    moveTask(ctx, first.id, { afterId: second.id });
    expect(order()).toEqual(["Third", "Second", "First"]);

    reorderTasks(ctx, [first.id, second.id, third.id], { stageId: stage.id });
    expect(order()).toEqual(["First", "Second", "Third"]);

    expectError(() => moveTask(ctx, first.id, { beforeId: second.id, afterId: third.id }), "invalid");
  });

  it("moves a task and its descendants to another board with fresh numbers", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const label = createLabel(ctx, alpha.id, { name: "Old board" });
    const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: parent.id });
    setTaskLabels(ctx, parent.id, [label.id]);
    expect(child.boardId).toBe(alpha.id);
    expect(child.stageId).toBeNull();
    expect(child.identifier).toBe("ALP-2");

    const moved = moveTask(ctx, parent.id, { boardId: beta.id });
    expect(moved.boardId).toBe(beta.id);
    expect(moved.identifier).toBe("BET-1");
    expect(moved.stageId).toBe(must(beta.stages[0]).id);
    expect(moved.labels).toEqual([]);

    const movedChild = must(getTask(ctx, child.id));
    expect(movedChild.boardId).toBe(beta.id);
    expect(movedChild.identifier).toBe("BET-2");
    expect(movedChild.stageId).toBeNull();
    expect(findTaskByIdentifier(ctx, "ALP-1")?.id).toBe(parent.id);
    expect(findTaskByIdentifier(ctx, "BET-1")?.id).toBe(parent.id);

    const nextOnAlpha = createTask(ctx, { boardId: alpha.id });
    expect(nextOnAlpha.identifier).toBe("ALP-3");
  });

  it("duplicates a subtree open with labels and places it after the original", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Ops" });
    const label = createLabel(ctx, board.id, { name: "Urgent", color: "#f00" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent", priority: "high" });
    const child = createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    setTaskLabels(ctx, parent.id, [label.id]);
    completeTask(ctx, parent.id);
    expect(getTask(ctx, parent.id)?.status).toBe("done");

    const copy = duplicateTask(ctx, parent.id);
    expect(copy.subtasks).toBe(1);
    expect(copy.task.status).toBe("open");
    expect(copy.task.completedAt).toBeNull();
    expect(copy.task.priority).toBe("high");
    expect(copy.task.labels.map((l) => l.name)).toEqual(["Urgent"]);
    expect(copy.task.identifier).toBe("OPS-3");
    const copiedChild = must(listSubtasks(ctx, copy.task.id)[0]);
    expect(copiedChild.title).toBe("Child");
    expect(copiedChild.status).toBe("open");
    expect(copiedChild.identifier).toBe("OPS-4");
    expect(child.id).not.toBe(copiedChild.id);
  });

  it("copies an overdue reminder as already fired and seen", () => {
    const ctx = createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-17T12:00:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Copy" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Overdue",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    const copy = duplicateTask(ctx, task.id).task;
    expect(copy.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect(copy.reminderSeenAt).toBe("2026-10-17T12:00:00.000Z");
  });

  it("returns subtask progress, tree, breadcrumb and descendant ids", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Tree" });
    const root = createTask(ctx, { boardId: board.id, title: "Root" });
    const child = createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: root.id });
    const grandchild = createTask(ctx, {
      boardId: board.id,
      title: "Grandchild",
      parentTaskId: child.id,
    });
    completeTask(ctx, grandchild.id);

    expect(taskDescendantIds(ctx, root.id).sort()).toEqual([child.id, grandchild.id].sort());
    const subtasks = listSubtasks(ctx, root.id);
    expect(subtasks[0]?.progress).toEqual({ done: 1, total: 1 });
    const tree = taskTree(ctx, root.id);
    expect(tree[0]?.subtasks[0]?.title).toBe("Grandchild");
    expect(tree[0]?.subtasks[0]?.status).toBe("done");
    expect(taskBreadcrumb(ctx, grandchild.id).map((b) => b.title)).toEqual(["Root", "Child"]);
    const rootDto = must(getTask(ctx, root.id));
    expect(rootDto.progress).toEqual({ done: 1, total: 2 });
  });

  it("soft deletes and restores a task subtree with comments", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Trashy" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
    const child = createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    createComment(ctx, parent.id, "Remember this");

    deleteTask(ctx, parent.id);
    expect(getTask(ctx, parent.id)).toBeNull();
    expect(getTask(ctx, child.id)).toBeNull();
    const trash = listTrash(ctx);
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatchObject({ type: "task", id: parent.id, label: "Parent" });

    restoreTask(ctx, parent.id);
    expect(getTask(ctx, parent.id)?.title).toBe("Parent");
    expect(getTask(ctx, child.id)?.title).toBe("Child");
    expect(countComments(ctx, parent.id)).toBe(1);
    expect(listTrash(ctx).total).toBe(0);
  });

  it("filters lists by due day, literal text, label and parent", () => {
    const ctx = createTestCtx({ tz: "Asia/Karachi" });
    const board = createBoard(ctx, { name: "Filters" });
    const label = createLabel(ctx, board.id, { name: "Red" });
    const main = createTask(ctx, {
      boardId: board.id,
      title: "50% off_x",
      notes: "notes",
      dueAt: "2026-10-17",
      priority: "high",
    });
    setTaskLabels(ctx, main.id, [label.id]);
    const timed = createTask(ctx, {
      boardId: board.id,
      title: "Timed",
      dueAt: "2026-10-16T20:00:00Z",
    });
    const undated = createTask(ctx, { boardId: board.id, title: "No date" });
    const child = createTask(ctx, {
      boardId: board.id,
      title: "Child",
      parentTaskId: main.id,
      dueAt: "2026-10-17",
    });

    const day = listTasks(ctx, {
      boardId: board.id,
      status: "open",
      dueFrom: "2026-10-17",
      dueTo: "2026-10-17",
    });
    expect(day.tasks.map((t) => t.id).sort()).toEqual([main.id, timed.id, child.id].sort());
    expect(day.total).toBe(3);

    expect(listTasks(ctx, { q: "50% off_x" }).tasks.map((t) => t.id)).toEqual([main.id]);
    expect(listTasks(ctx, { q: "%" }).tasks.map((t) => t.id)).toEqual([main.id]);
    expect(listTasks(ctx, { labelId: label.id }).tasks.map((t) => t.id)).toEqual([main.id]);
    expect(listTasks(ctx, { parentTaskId: null, boardId: board.id }).total).toBe(3);
    expect(listTasks(ctx, { parentTaskId: main.id }).tasks.map((t) => t.id)).toEqual([child.id]);
    expect(listTasks(ctx, { boardId: board.id }, { limit: 2, offset: 1 }).total).toBe(4);
    expect(listTasks(ctx, { boardId: board.id, q: "No date" }).tasks[0]?.id).toBe(undated.id);
  });

  it("resolves KEY-N task ids before cycle checks, neighbour lookups and reopen", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Keys" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
    const child = createTask(ctx, { boardId: board.id, title: "Child", parentTaskId: parent.id });
    const sibling = createTask(ctx, { boardId: board.id, title: "Sibling" });
    const order = () => must(boardCards(ctx, board.id).columns[0]).tasks.map((t) => t.title);

    expectError(() => moveTask(ctx, parent.id, { parentTaskId: parent.identifier }), "invalid");
    expectError(() => moveTask(ctx, parent.id, { parentTaskId: child.identifier }), "invalid");
    expectError(() => updateTask(ctx, parent.id, { parentTaskId: parent.identifier }), "invalid");
    expectError(() => updateTask(ctx, parent.id, { parentTaskId: child.identifier }), "invalid");

    // The same parent given as KEY-N is not a move.
    expect(updateTask(ctx, child.id, { parentTaskId: parent.identifier }).parentTaskId).toBe(parent.id);

    expect(order()).toEqual(["Parent", "Sibling"]);
    moveTask(ctx, sibling.id, { beforeId: parent.identifier });
    expect(order()).toEqual(["Sibling", "Parent"]);
    moveTask(ctx, sibling.id, { afterId: parent.identifier });
    expect(order()).toEqual(["Parent", "Sibling"]);

    completeTask(ctx, parent.id);
    const reopened = reopenTask(ctx, parent.identifier, [child.identifier]);
    expect(reopened.map((t) => t.id).sort()).toEqual([parent.id, child.id].sort());
    expect(getTask(ctx, parent.id)?.status).toBe("open");
    expect(getTask(ctx, child.id)?.status).toBe("open");
  });

  it("refuses archiving the default board and refuses moving tasks into archived boards", () => {
    const ctx = createTestCtx();
    const main = createBoard(ctx, { name: "Main" });
    const archived = createBoard(ctx, { name: "Archive" });
    expect(main.isDefault).toBe(true);

    expectError(() => archiveBoard(ctx, main.id), "invalid");
    archiveBoard(ctx, archived.id, true);
    expect(listBoards(ctx).map((b) => b.id)).toEqual([main.id]);
    expect(
      listBoards(ctx, { includeArchived: true })
        .map((b) => b.id)
        .sort(),
    ).toEqual([archived.id, main.id].sort());
    expectError(() => createTask(ctx, { boardId: archived.id, title: "Nope" }), "invalid");

    const task = createTask(ctx, { boardId: main.id, title: "Move me" });
    expectError(() => moveTask(ctx, task.id, { boardId: archived.id }), "invalid");
    expectError(() => updateTask(ctx, task.id, { boardId: archived.id }), "invalid");
  });

  it("groups board cards by stage order with full per-stage counts", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Kanban" });
    const [, doing] = board.stages;
    createTask(ctx, { boardId: board.id, title: "A" });
    createTask(ctx, { boardId: board.id, title: "B" });
    createTask(ctx, { boardId: board.id, title: "C", stageId: must(doing).id });

    const cards = boardCards(ctx, board.id, { status: "open", limit: 1 });
    expect(cards.columns.map((c) => c.name)).toEqual(["Backlog", "Doing", "Done"]);
    expect(cards.columns[0]?.count).toBe(2);
    expect(cards.columns[0]?.tasks.map((t) => t.title)).toEqual(["A"]);
    expect(cards.columns[1]?.count).toBe(1);
    expect(cards.columns[1]?.tasks.map((t) => t.title)).toEqual(["C"]);
    expect(cards.columns[2]?.count).toBe(0);

    const first = cards.columns[0]?.tasks[0];
    expect(first?.title).toBe("A");
    if (first) {
      updateTask(ctx, first.id, { title: "A2" });
      expect(getTask(ctx, first.id)?.title).toBe("A2");
    }
  });

  it("guards text updates with expected values and reports stale writes without side effects", () => {
    const events: unknown[] = [];
    const ctx = createTestCtx({ onChange: (event) => events.push(event) });
    const board = createBoard(ctx, { name: "Conflicts" });
    const task = createTask(ctx, { boardId: board.id, title: "Before", notes: "Old notes" });

    const updated = updateTask(ctx, task.id, { title: "After", expected: { title: "Before" } });
    expect(updated.title).toBe("After");
    expect(updated.notes).toBe("Old notes");

    const eventsBefore = events.length;
    const activityBefore = listActivity(ctx, { taskId: task.id, limit: 50 }).length;
    let stale: ServiceError | undefined;
    try {
      updateTask(ctx, task.id, { title: "Mine", notes: "Mine", expected: { title: "Before" } });
    } catch (err) {
      stale = err as ServiceError;
    }
    expect(stale).toBeInstanceOf(ServiceError);
    expect(stale?.code).toBe("stale_write");
    expect(stale?.details?.task).toMatchObject({ id: task.id, title: "After", notes: "Old notes" });
    expect(getTask(ctx, task.id)).toMatchObject({ title: "After", notes: "Old notes" });
    expect(events.length).toBe(eventsBefore);
    const activity = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(activity.length).toBe(activityBefore);
    expect(JSON.stringify(activity)).not.toContain("expected");

    // The stored value already equals the value being saved, so this is not a conflict.
    const same = updateTask(ctx, task.id, { title: "After", expected: { title: "Before" } });
    expect(same.title).toBe("After");

    // null and "" are equal for notes and title.
    const noteless = createTask(ctx, { boardId: board.id, title: "Notes" });
    const empty = updateTask(ctx, noteless.id, {
      notes: "Fresh notes",
      expected: { notes: "" },
    });
    expect(empty.notes).toBe("Fresh notes");
    const untitled = createTask(ctx, { boardId: board.id, title: null });
    const named = updateTask(ctx, untitled.id, { title: "Named", expected: { title: "" } });
    expect(named.title).toBe("Named");

    // Omitting expected keeps the old behaviour.
    const unguarded = updateTask(ctx, task.id, { notes: "Unguarded" });
    expect(unguarded.notes).toBe("Unguarded");
  });
});

describe("custom properties", () => {
  it("validates values per type, updates partially by name, and copies properties on duplicate", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Properties" });
    const text = createProperty(ctx, board.id, { name: "Summary", type: "text" });
    const points = createProperty(ctx, board.id, { name: "Points", type: "number" });
    const due = createProperty(ctx, board.id, { name: "Due Day", type: "date" });
    const flag = createProperty(ctx, board.id, { name: "Flag", type: "checkbox" });
    const link = createProperty(ctx, board.id, { name: "Link", type: "url" });
    const area = createProperty(ctx, board.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }, { name: "Frontend" }],
    });
    const tags = createProperty(ctx, board.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "Alpha" }, { name: "Beta" }],
    });
    const [backend, frontend] = area.options;
    const [alpha, beta] = tags.options;
    if (!backend || !frontend || !alpha || !beta) throw new Error("options missing");

    const task = createTask(ctx, {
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
    const updated = updateTask(ctx, task.id, {
      properties: { Points: 5, Area: "Frontend" },
    });
    expect(updated.properties).toMatchObject({
      [text.id]: "Hello",
      [points.id]: 5,
      [area.id]: frontend.id,
    });

    const copy = duplicateTask(ctx, task.id);
    expect(copy.task.properties).toEqual(updated.properties);

    const cleared = updateTask(ctx, task.id, { properties: { Summary: null, Tags: [] } });
    expect(cleared.properties?.[text.id]).toBeUndefined();
    expect(cleared.properties?.[tags.id]).toBeUndefined();

    expectError(() => updateTask(ctx, task.id, { properties: { Summary: "x".repeat(2001) } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Points: "five" } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Points: Number.NaN } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { "Due Day": "2026-02-31" } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Flag: "true" } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Link: "ftp://example.com" } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Area: "Nowhere" } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Tags: "Alpha" } }), "invalid");
    expectError(() => updateTask(ctx, task.id, { properties: { Nope: "x" } }), "invalid");
  });

  it("supports property and option names like __proto__ and constructor everywhere", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Strange names" });
    const proto = createProperty(ctx, board.id, {
      name: "__proto__",
      type: "select",
      options: [{ name: "__proto__" }, { name: "constructor" }],
    });
    const ctor = createProperty(ctx, board.id, { name: "constructor", type: "text" });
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
    const task = createTask(ctx, { boardId: board.id, title: "Task", properties: input });
    expect(task.properties?.[proto.id]).toBe(optionProto.id);
    expect(task.properties?.[ctor.id]).toBe("literal");
    expect(readableTaskProperties(ctx, board.id, task.properties ?? {})).toEqual({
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
    const updated = updateTask(ctx, task.id, { properties: update });
    expect(updated.properties?.[proto.id]).toBe(
      proto.options.find((option) => option.name === "constructor")?.id,
    );
  });

  it("removes a deleted select option from task values and logs readable activity", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Option removal" });
    const area = createProperty(ctx, board.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }, { name: "Frontend" }],
    });
    const tags = createProperty(ctx, board.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "Alpha" }, { name: "Beta" }],
    });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Task",
      properties: { Area: "Backend", Tags: ["Alpha", "Beta"] },
    });
    const frontend = area.options.find((option) => option.name === "Frontend");
    const beta = tags.options.find((option) => option.name === "Beta");
    if (!frontend || !beta) throw new Error("options missing");

    updateProperty(ctx, area.id, { options: [{ id: frontend.id, name: "Frontend" }] });
    updateProperty(ctx, tags.id, { options: [{ id: beta.id, name: "Beta" }] });

    const after = must(getTask(ctx, task.id));
    expect(after.properties?.[area.id]).toBeUndefined();
    expect(after.properties?.[tags.id]).toEqual([beta.id]);
    const activity = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(JSON.stringify(activity)).toContain('"Area":{"from":"Backend","to":null}');
    expect(JSON.stringify(activity)).toContain('"Tags":{"from":["Alpha","Beta"],"to":["Beta"]}');
  });

  it("merges consecutive owner notes saves into one activity row", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const events: string[] = [];
    const ctx = createTestCtx({
      now: () => now,
      onChange: (event) => events.push(`${event.entity}.${event.action}`),
    });
    const board = createBoard(ctx, { name: "Notes" });
    const task = createTask(ctx, { boardId: board.id, title: "Task", notes: "start" });
    const tick = (ms: number) => {
      now = new Date(now.getTime() + ms);
    };
    const activityBefore = listActivity(ctx, { taskId: task.id, limit: 50 }).length;
    const eventsBefore = events.length;

    tick(60_000);
    updateTask(ctx, task.id, { notes: "draft" });
    tick(60_000);
    updateTask(ctx, task.id, { notes: "final" });
    expect(events.length - eventsBefore).toBe(2);
    let rows = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 1);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "start", to: "final" } } });

    tick(60_000);
    updateTask(ctx, task.id, { notes: "start" });
    rows = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 1);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "start", to: "start" } } });

    tick(60_000);
    updateTask({ ...ctx, actor: "token:Claude" }, task.id, { notes: "agent" });
    tick(60_000);
    updateTask(ctx, task.id, { notes: "owner" });
    rows = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 3);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "agent", to: "owner" } } });

    logActivity(ctx, {
      taskId: task.id,
      boardId: board.id,
      action: "task.updated",
      batchId: "batch-1",
      details: { changes: { notes: { from: "owner", to: "batched" } } },
    });
    tick(60_000);
    updateTask(ctx, task.id, { notes: "typed" });
    rows = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 5);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "owner", to: "typed" } } });

    tick(11 * 60_000);
    updateTask(ctx, task.id, { notes: "later" });
    rows = listActivity(ctx, { taskId: task.id, limit: 50 });
    expect(rows.length).toBe(activityBefore + 6);
    expect(rows[0]?.details).toEqual({ changes: { notes: { from: "typed", to: "later" } } });
  });
});
