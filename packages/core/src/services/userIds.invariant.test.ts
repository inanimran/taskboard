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
  removeAttachment,
  reopenTask,
  restoreAttachment,
  restoreBoard,
  restoreComment,
  restoreStage,
  restoreTask,
  undoBatch,
  updateTask,
} from "../index";
import { createTestCtx, createTestFiles, testDb } from "../testing";

describe("user id invariant", () => {
  it("writes the owner id beside every label across all tables and contexts", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const tick = (ms = 1_000) => {
      now = new Date(now.getTime() + ms);
    };
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair", now: () => now });
    const agentAlex = { ...alex, actor: "token:alex-agent" };
    const agentBlair = { ...blair, actor: "token:blair-agent" };
    const system = await createTestCtx({ db: testDb(alex), actor: "system", userId: null, now: () => now });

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
    await updateTask(blair, target.id, { title: "Target edited", notes: `See @${target.identifier}` });

    const source = await createTask(alex, {
      boardId: board.id,
      stageId: todo.id,
      title: "Source",
      notes: `See @${target.identifier}`,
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

    // Reopening a completed task records an activity with the current account.
    const reopenable = await createTask(blair, {
      boardId: board.id,
      stageId: todo.id,
      title: "Reopen me",
    });
    tick();
    await completeTask(agentAlex, reopenable.id);
    tick();
    await reopenTask(agentBlair, reopenable.id);

    // A repeating task with subtasks and mentions copies them on spawn, then its spawn is undone.
    const repeating = await createTask(agentAlex, {
      boardId: board.id,
      stageId: todo.id,
      title: "Repeat with kids",
      notes: `See @${target.identifier}`,
      recurrence: "daily",
      dueAt: "2026-12-23",
    });
    await createTask(blair, {
      boardId: board.id,
      parentTaskId: repeating.id,
      title: "Repeat child",
      notes: `Also @${target.identifier}`,
    });
    tick();
    const spawned = await completeTask(agentAlex, repeating.id);
    expect(spawned.spawned?.mentions?.length).toBeGreaterThan(0);
    tick();
    await reopenTask(agentAlex, repeating.id, undefined, { undoCompletion: true });
    expect(spawned.spawned).not.toBeNull();

    // Restoring a task that would close a dependency circle prunes the edge and logs it.
    const depA = await createTask(alex, { boardId: board.id, title: "Dep A" });
    const depB = await createTask(blair, { boardId: board.id, title: "Dep B" });
    const depC = await createTask(agentAlex, { boardId: board.id, title: "Dep C" });
    await updateTask(alex, depA.id, { dependsOn: [depB.id] });
    await updateTask(blair, depB.id, { dependsOn: [depC.id] });
    tick();
    await deleteTask(blair, depB.id);
    tick();
    await updateTask(agentAlex, depC.id, { addDependsOn: [depA.id] });
    tick();
    await restoreTask(alex, depB.id);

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
    await deleteComment(blair, comment.id);
    tick();
    await restoreComment(blair, comment.id);

    const files = createTestFiles();
    const { attachment } = await files.upload(agentBlair, target.id);
    if (!attachment) throw new Error("missing attachment");
    tick();
    await removeAttachment(alex, attachment.id);
    tick();
    await restoreAttachment(agentAlex, attachment.id);
    tick();
    await removeAttachment(blair, attachment.id);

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

    const expectedOwner = new Map<string, string | null>([
      ["alex", alex.userId],
      ["blair", blair.userId],
      ["token:alex-agent", alex.userId],
      ["token:blair-agent", blair.userId],
      ["system", null],
    ]);

    const catalog = await testDb(alex).execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name
      from information_schema.columns
      where table_schema = 'public'
      order by table_name, column_name
    `);
    const columnsByTable = new Map<string, Set<string>>();
    for (const row of catalog.rows) {
      const columns = columnsByTable.get(row.table_name) ?? new Set<string>();
      columns.add(row.column_name);
      columnsByTable.set(row.table_name, columns);
    }
    const pairs: Array<[string, string, string]> = [];
    for (const [table, columns] of columnsByTable) {
      for (const column of columns) {
        if (column !== "user_id" && !column.endsWith("_user_id")) continue;
        let labelColumn: string | undefined;
        if (column === "user_id") {
          if (columns.has("actor")) labelColumn = "actor";
        } else {
          const base = column.slice(0, -"_user_id".length);
          if (columns.has(`${base}_label`)) labelColumn = `${base}_label`;
          else if (columns.has(base)) labelColumn = base;
        }
        if (labelColumn) pairs.push([table, labelColumn, column]);
      }
    }
    expect(pairs.length).toBeGreaterThanOrEqual(9);
    for (const [table, labelColumn, idColumn] of pairs) {
      const result = await testDb(alex).execute<{ id: string; label: string | null; userId: string | null }>(
        sql.raw(`select id, "${labelColumn}" as label, "${idColumn}" as "userId" from "${table}"`),
      );
      expect(result.rows.length, `${table} has rows`).toBeGreaterThan(0);
      let labeled = 0;
      for (const row of result.rows) {
        if (row.label === null) continue;
        labeled += 1;
        const where = `${table}.${labelColumn} on ${row.id} (${row.label})`;
        if (row.label === "system") {
          expect(row.userId, `${where} must not have an owner`).toBeNull();
          continue;
        }
        expect(expectedOwner.has(row.label), `${where} is a known label`).toBe(true);
        expect(row.userId, `${where} must have an owner`).not.toBeNull();
        expect(row.userId, `${where} must have the right owner`).toBe(expectedOwner.get(row.label));
      }
      expect(labeled, `${table}.${labelColumn} is used`).toBeGreaterThan(0);
    }
  });
});
