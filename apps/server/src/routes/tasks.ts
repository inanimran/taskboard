import {
  assignmentSeenSchema,
  buildAgentPrompt,
  bulkUpdateSchema,
  bulkUpdateTasks,
  completeTask,
  confirmReminders,
  createTask,
  deleteTask,
  duplicateTask,
  getStage,
  getTask,
  listSubtasks,
  listTasks,
  markAssignmentsSeen,
  moveTask,
  moveTaskToDay,
  moveTaskToDaySchema,
  reminderConfirmSchema,
  reopenTask,
  reorderTasks,
  resolveBoardId,
  resolveTaskId,
  restoreTask,
  ServiceError,
  setTaskLabels,
  setTaskLabelsSchema,
  taskBreadcrumb,
  taskCompleteSchema,
  taskCreateSchema,
  taskMoveSchema,
  taskPatchSchema,
  taskQuerySchema,
  taskReopenSchema,
  taskReorderSchema,
  taskTree,
  undoBatch,
  updateTask,
  withIdempotency,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseIdempotencyKey, parseQuery, requireSession } from "../http";

export const taskRoutes = new Hono<AppEnv>();

taskRoutes.get("/tasks", async (c) => {
  const query = parseQuery(c, taskQuerySchema, {
    nullable: ["parentTaskId"],
    lists: ["assigneeId"],
    nonEmpty: ["assigneeId"],
  });
  const { limit, offset, ...filters } = query;
  return c.json(await listTasks(c.get("ctx"), filters, { limit, offset }));
});

taskRoutes.post("/tasks", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, taskCreateSchema);
  const ctx = c.get("ctx");
  if (idempotencyKey === undefined) return c.json(await createTask(ctx, input), 201);
  const boardId = input.boardId ? await resolveBoardId(ctx, input.boardId) : null;
  const stageId = input.stageId ? await getStage(ctx, input.stageId) : null;
  const parentTaskId = input.parentTaskId
    ? await resolveTaskId(ctx, input.parentTaskId, { includeTrashed: true })
    : null;
  const resolvedDependsOn: string[] = [];
  if (input.dependsOn) {
    for (const id of input.dependsOn) {
      resolvedDependsOn.push(await resolveTaskId(ctx, id, { includeTrashed: true }));
    }
  }
  const dependsOn = [...new Set(resolvedDependsOn)].sort();
  const request = {
    title: input.title ?? null,
    notes: input.notes ?? null,
    boardId: input.boardId ? (boardId ?? input.boardId) : null,
    stageId: input.stageId ? (stageId?.id ?? input.stageId) : null,
    status: input.status ?? "open",
    priority: input.priority ?? "none",
    dueAt: input.dueAt ?? null,
    remindOffset: input.remindOffset ?? null,
    recurrence: input.recurrence ?? null,
    parentTaskId,
    assigneeId: input.assigneeId ?? null,
    labelIds: input.labelIds ? [...new Set(input.labelIds)].sort() : [],
    properties: input.properties ?? {},
    dependsOn,
    ...(input.position !== undefined ? { position: input.position } : {}),
  };
  const created = await withIdempotency(
    ctx,
    { key: idempotencyKey, kind: "task", request },
    (ctx) => createTask(ctx, input),
    (ctx, id) => getTask(ctx, id),
  );
  return c.json(created, 201);
});

taskRoutes.post("/tasks/reorder", async (c) => {
  const { ids, parentTaskId, stageId } = await parseBody(c, taskReorderSchema);
  await reorderTasks(c.get("ctx"), ids, { parentTaskId, stageId });
  return c.body(null, 204);
});

taskRoutes.post("/tasks/bulk", async (c) => {
  const { ids, dryRun, ...patch } = await parseBody(c, bulkUpdateSchema);
  return c.json(await bulkUpdateTasks(c.get("ctx"), ids, patch, { dryRun }));
});

taskRoutes.post("/reminders/confirm", async (c) => {
  requireSession(c);
  const { ids } = await parseBody(c, reminderConfirmSchema);
  return c.json({ confirmed: await confirmReminders(c.get("ctx"), ids) });
});

taskRoutes.post("/assignments/seen", async (c) => {
  requireSession(c);
  const { ids } = await parseBody(c, assignmentSeenSchema);
  return c.json({ seen: await markAssignmentsSeen(c.get("ctx"), ids) });
});

taskRoutes.post("/batches/:id/undo", async (c) => {
  return c.json(await undoBatch(c.get("ctx"), c.req.param("id")));
});

taskRoutes.post("/tasks/:idOrKey/move", async (c) => {
  const move = await parseBody(c, taskMoveSchema);
  return c.json(await moveTask(c.get("ctx"), c.req.param("idOrKey"), move));
});

taskRoutes.post("/tasks/:idOrKey/move-to-day", async (c) => {
  const { day } = await parseBody(c, moveTaskToDaySchema);
  return c.json(await moveTaskToDay(c.get("ctx"), c.req.param("idOrKey"), day));
});

taskRoutes.put("/tasks/:idOrKey/labels", async (c) => {
  const { labelIds } = await parseBody(c, setTaskLabelsSchema);
  return c.json(await setTaskLabels(c.get("ctx"), c.req.param("idOrKey"), labelIds));
});

taskRoutes.get("/tasks/:idOrKey/agent-prompt", async (c) => {
  return c.json({ prompt: await buildAgentPrompt(c.get("ctx"), c.req.param("idOrKey")) });
});

taskRoutes.get("/tasks/:idOrKey/subtasks", async (c) => {
  return c.json(await listSubtasks(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.get("/tasks/:idOrKey/tree", async (c) => {
  return c.json(await taskTree(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.get("/tasks/:idOrKey/breadcrumb", async (c) => {
  return c.json(await taskBreadcrumb(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.post("/tasks/:idOrKey/complete", async (c) => {
  const opts = await parseBody(c, taskCompleteSchema);
  return c.json(await completeTask(c.get("ctx"), c.req.param("idOrKey"), opts));
});

taskRoutes.post("/tasks/:idOrKey/reopen", async (c) => {
  const { ids, undoCompletion } = await parseBody(c, taskReopenSchema);
  return c.json(await reopenTask(c.get("ctx"), c.req.param("idOrKey"), ids, { undoCompletion }));
});

function countTree(nodes: Awaited<ReturnType<typeof taskTree>>): number {
  return nodes.reduce((sum, node) => sum + 1 + countTree(node.subtasks), 0);
}

taskRoutes.post("/tasks/:idOrKey/duplicate", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const idOrKey = c.req.param("idOrKey");
  const ctx = c.get("ctx");
  if (idempotencyKey === undefined) return c.json(await duplicateTask(ctx, idOrKey), 201);
  const taskId = await resolveTaskId(ctx, idOrKey, { includeTrashed: true });
  const created = await withIdempotency(
    ctx,
    { key: idempotencyKey, kind: "task_duplicate", request: { taskId } },
    async (ctx) => {
      const result = await duplicateTask(ctx, taskId);
      return { id: result.task.id, result };
    },
    async (ctx, id) => {
      const task = await getTask(ctx, id);
      if (!task) return null;
      return {
        id: task.id,
        result: { task, subtasks: countTree(await taskTree(ctx, task.id)) },
      };
    },
  );
  return c.json(created.result, 201);
});

taskRoutes.post("/tasks/:idOrKey/restore", async (c) => {
  return c.json(await restoreTask(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.get("/tasks/:idOrKey", async (c) => {
  const task = await getTask(c.get("ctx"), c.req.param("idOrKey"));
  if (!task) throw new ServiceError("not_found", "Task not found");
  return c.json(task);
});

taskRoutes.patch("/tasks/:idOrKey", async (c) => {
  const patch = await parseBody(c, taskPatchSchema);
  return c.json(await updateTask(c.get("ctx"), c.req.param("idOrKey"), patch));
});

taskRoutes.delete("/tasks/:idOrKey", async (c) => {
  await deleteTask(c.get("ctx"), c.req.param("idOrKey"));
  return c.body(null, 204);
});
