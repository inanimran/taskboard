import {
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

taskRoutes.get("/tasks", (c) => {
  const query = parseQuery(c, taskQuerySchema, { nullable: ["parentTaskId"] });
  const { limit, offset, ...filters } = query;
  return c.json(listTasks(c.get("ctx"), filters, { limit, offset }));
});

taskRoutes.post("/tasks", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, taskCreateSchema);
  const ctx = c.get("ctx");
  const create = () => createTask(ctx, input);
  if (idempotencyKey === undefined) return c.json(create(), 201);
  const request = {
    title: input.title ?? null,
    notes: input.notes ?? null,
    boardId: input.boardId ? (resolveBoardId(ctx, input.boardId) ?? input.boardId) : null,
    stageId: input.stageId ? (getStage(ctx, input.stageId)?.id ?? input.stageId) : null,
    status: input.status ?? "open",
    priority: input.priority ?? "none",
    dueAt: input.dueAt ?? null,
    remindOffset: input.remindOffset ?? null,
    recurrence: input.recurrence ?? null,
    parentTaskId: input.parentTaskId ? resolveTaskId(ctx, input.parentTaskId) : null,
    labelIds: input.labelIds ? [...new Set(input.labelIds)].sort() : [],
    properties: input.properties ?? {},
    dependsOn: input.dependsOn
      ? [...new Set(input.dependsOn.map((id) => resolveTaskId(ctx, id)))].sort()
      : [],
    ...(input.position !== undefined ? { position: input.position } : {}),
  };
  const created = withIdempotency(ctx, { key: idempotencyKey, kind: "task", request }, create, (id) =>
    getTask(ctx, id),
  );
  return c.json(created, 201);
});

taskRoutes.post("/tasks/reorder", async (c) => {
  const { ids, parentTaskId, stageId } = await parseBody(c, taskReorderSchema);
  reorderTasks(c.get("ctx"), ids, { parentTaskId, stageId });
  return c.body(null, 204);
});

taskRoutes.post("/tasks/bulk", async (c) => {
  const { ids, dryRun, ...patch } = await parseBody(c, bulkUpdateSchema);
  return c.json(bulkUpdateTasks(c.get("ctx"), ids, patch, { dryRun }));
});

taskRoutes.post("/reminders/confirm", async (c) => {
  requireSession(c);
  const { ids } = await parseBody(c, reminderConfirmSchema);
  return c.json({ confirmed: confirmReminders(c.get("ctx"), ids) });
});

taskRoutes.post("/batches/:id/undo", (c) => {
  return c.json(undoBatch(c.get("ctx"), c.req.param("id")));
});

taskRoutes.post("/tasks/:idOrKey/move", async (c) => {
  const move = await parseBody(c, taskMoveSchema);
  return c.json(moveTask(c.get("ctx"), c.req.param("idOrKey"), move));
});

taskRoutes.post("/tasks/:idOrKey/move-to-day", async (c) => {
  const { day } = await parseBody(c, moveTaskToDaySchema);
  return c.json(moveTaskToDay(c.get("ctx"), c.req.param("idOrKey"), day));
});

taskRoutes.put("/tasks/:idOrKey/labels", async (c) => {
  const { labelIds } = await parseBody(c, setTaskLabelsSchema);
  return c.json(setTaskLabels(c.get("ctx"), c.req.param("idOrKey"), labelIds));
});

taskRoutes.get("/tasks/:idOrKey/agent-prompt", (c) => {
  return c.json({ prompt: buildAgentPrompt(c.get("ctx"), c.req.param("idOrKey")) });
});

taskRoutes.get("/tasks/:idOrKey/subtasks", (c) => {
  return c.json(listSubtasks(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.get("/tasks/:idOrKey/tree", (c) => {
  return c.json(taskTree(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.get("/tasks/:idOrKey/breadcrumb", (c) => {
  return c.json(taskBreadcrumb(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.post("/tasks/:idOrKey/complete", async (c) => {
  const opts = await parseBody(c, taskCompleteSchema);
  return c.json(completeTask(c.get("ctx"), c.req.param("idOrKey"), opts));
});

taskRoutes.post("/tasks/:idOrKey/reopen", async (c) => {
  const { ids, undoCompletion } = await parseBody(c, taskReopenSchema);
  return c.json(reopenTask(c.get("ctx"), c.req.param("idOrKey"), ids, { undoCompletion }));
});

taskRoutes.post("/tasks/:idOrKey/duplicate", (c) => {
  return c.json(duplicateTask(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.post("/tasks/:idOrKey/restore", (c) => {
  return c.json(restoreTask(c.get("ctx"), c.req.param("idOrKey")));
});

taskRoutes.get("/tasks/:idOrKey", (c) => {
  const task = getTask(c.get("ctx"), c.req.param("idOrKey"));
  if (!task) throw new ServiceError("not_found", "Task not found");
  return c.json(task);
});

taskRoutes.patch("/tasks/:idOrKey", async (c) => {
  const patch = await parseBody(c, taskPatchSchema);
  return c.json(updateTask(c.get("ctx"), c.req.param("idOrKey"), patch));
});

taskRoutes.delete("/tasks/:idOrKey", (c) => {
  deleteTask(c.get("ctx"), c.req.param("idOrKey"));
  return c.body(null, 204);
});
