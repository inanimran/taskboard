import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createComment,
  createStage,
  createTask,
  deleteBoard,
  deleteComment,
  deleteStage,
  deleteTask,
  duplicateTask,
  fireDueReminders,
  restoreBoard,
  restoreComment,
  restoreStage,
  restoreTask,
  undoBatch,
  updateTask,
} from "../index";
import { createTestCtx } from "../testing";

describe("user id invariant", () => {
  it("writes the owner id beside every label across all tables and contexts", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const tick = (ms = 1_000) => {
      now = new Date(now.getTime() + ms);
    };
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({ db: alex.db, actor: "blair", now: () => now });
    const agentAlex = { ...alex, actor: "token:alex-agent" };
    const agentBlair = { ...blair, actor: "token:blair-agent" };
    const system = await createTestCtx({ db: alex.db, actor: "system", userId: null, now: () => now });

    const board = await createBoard(alex, {
      name: "Invariant",
      key: "INV",
      stages: ["Todo", "Doing", "Done"],
    });
    const [todo, doing] = board.stages;
    if (!todo || !doing) throw new Error("missing stages");

    const target = await createTask(alex, { boardId: board.id, stageId: todo.id, title: "Target" });
    const reminder = await createTask(blair, {
      boardId: board.id,
      stageId: todo.id,
      title: "Reminder",
      dueAt: now.toISOString(),
      remindOffset: 0,
    });
    const recurring = await createTask(agentAlex, {
      boardId: board.id,
      stageId: todo.id,
      title: "Repeat",
      recurrence: "daily",
      dueAt: "2026-12-23",
    });

    tick();
    await updateTask(blair, target.id, { title: "Target edited", notes: "See @INV-2" });

    const source = await createTask(alex, {
      boardId: board.id,
      stageId: todo.id,
      title: "Source",
      notes: "See @INV-1",
    });
    tick();
    const copy = await duplicateTask(agentBlair, source.id);
    expect(copy.task.mentions?.length).toBeGreaterThan(0);

    tick();
    const comment = await createComment(agentBlair, target.id, "Agent note");
    tick();
    await createComment(alex, target.id, "Alex note");

    tick();
    await completeTask(agentAlex, recurring.id);

    tick();
    const bulk = await bulkUpdateTasks(blair, [target.id], { priority: "high" });
    if (!bulk.batchId) throw new Error("missing bulk batch");
    await undoBatch(blair, bulk.batchId);

    tick();
    await deleteStage(agentAlex, doing.id, { moveTo: todo.id });
    tick();
    await restoreStage(agentAlex, doing.id);

    const tempStage = await createStage(agentBlair, board.id, { name: "Temp" });
    tick();
    await deleteStage(alex, tempStage.id, { moveTo: todo.id });
    tick();
    await restoreStage(blair, tempStage.id);

    const tempTask = await createTask(agentAlex, {
      boardId: board.id,
      stageId: todo.id,
      title: "Temp task",
    });
    tick();
    await deleteTask(blair, tempTask.id);
    tick();
    await restoreTask(alex, tempTask.id);

    tick();
    await deleteComment(alex, comment.id);
    tick();
    await restoreComment(blair, comment.id);

    const tempBoard = await createBoard(alex, { name: "Temp board", key: "TMP" });
    tick();
    await deleteBoard(blair, tempBoard.id);
    tick();
    await restoreBoard(alex, tempBoard.id);

    // Leave a whole trashed board behind so every deleted_by pair is checked too.
    const trashBoard = await createBoard(alex, { name: "Trash board", key: "TRB" });
    const trashStage = trashBoard.stages[0];
    if (!trashStage) throw new Error("missing trash stage");
    const trashTask = await createTask(agentAlex, {
      boardId: trashBoard.id,
      stageId: trashStage.id,
      title: "Trashed",
    });
    await createComment(blair, trashTask.id, "Trashed comment");
    tick();
    await deleteBoard(blair, trashBoard.id);

    tick();
    await fireDueReminders(system, now);
    expect(reminder.id).toBeTruthy();

    const expectedOwner: Record<string, string | null> = {
      alex: alex.userId,
      blair: blair.userId,
      "token:alex-agent": alex.userId,
      "token:blair-agent": blair.userId,
      system: null,
    };

    const pairs: Array<[string, string, string]> = [
      ["task_activity", "actor", "user_id"],
      ["task_batches", "actor", "user_id"],
      ["task_mentions", "actor", "user_id"],
      ["task_comments", "author_label", "author_user_id"],
      ["task_comments", "deleted_by", "deleted_by_user_id"],
      ["tasks", "created_by", "created_by_user_id"],
      ["tasks", "deleted_by", "deleted_by_user_id"],
      ["boards", "deleted_by", "deleted_by_user_id"],
      ["board_stages", "deleted_by", "deleted_by_user_id"],
    ];
    for (const [table, labelColumn, idColumn] of pairs) {
      const result = await alex.db.execute<{ id: string; label: string | null; userId: string | null }>(
        sql.raw(`select id, "${labelColumn}" as label, "${idColumn}" as "userId" from "${table}"`),
      );
      expect(result.rows.length, `${table} has rows`).toBeGreaterThan(0);
      for (const row of result.rows) {
        if (row.label === null) continue;
        const where = `${table}.${labelColumn} on ${row.id} (${row.label})`;
        if (row.label === "system") {
          expect(row.userId, `${where} must not have an owner`).toBeNull();
          continue;
        }
        expect(Object.hasOwn(expectedOwner, row.label), `${where} is a known label`).toBe(true);
        expect(row.userId, `${where} must have an owner`).not.toBeNull();
        expect(row.userId, `${where} must have the right owner`).toBe(expectedOwner[row.label]);
      }
    }
  });
});
