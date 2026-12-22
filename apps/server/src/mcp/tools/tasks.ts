import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  agentQuestionDigests,
  type Board,
  buildAgentPrompt,
  type Ctx,
  completeTask,
  countComments,
  countMentionedIn,
  createTask,
  deleteTask,
  duplicateTask,
  getDefaultBoardId,
  getTask,
  listActivity,
  listComments,
  listMentionedIn,
  listSubtasks,
  listTasks,
  loadCommentMentions,
  moveTask,
  moveTaskToDay,
  moveTaskToDaySchema,
  propertyMapSchema,
  type QuestionRow,
  reopenTask,
  requireBoard,
  restoreTask,
  ServiceError,
  setTaskLabels,
  type Task,
  taskCompleteSchema,
  taskCreateSchema,
  taskMoveSchema,
  taskPatchSchema,
  taskQuerySchema,
  taskReopenSchema,
  tx,
  updateTask,
} from "@taskboard/core";
import { z } from "zod";
import {
  propertyDefsFor,
  renderActivity,
  renderComment,
  renderMentionedIn,
  renderTask,
  renderTaskDetail,
  stageNamesFor,
} from "../render";
import { requireTask, resolveBoard, resolveLabelIds, resolveStage } from "../resolve";
import { boardRef, labelRef, runTool, stageRef, taskRef } from "./shared";

type MoveTargetInput = {
  board?: string;
  stage?: string;
  parent?: string | null;
};

type ResolvedMoveTarget = {
  board?: Board;
  parentTask?: Task | null;
  targetBoardId: string;
  stageId?: string;
};

/**
 * Shared board/parent/stage resolution for update_task and move_task. Validates that a board
 * override agrees with the parent, rejects a stage on a subtask, and resolves stage names on the
 * target board.
 */
function resolveMoveTarget(ctx: Ctx, current: Task, input: MoveTargetInput): ResolvedMoveTarget {
  const board = input.board !== undefined ? resolveBoard(ctx, input.board) : undefined;
  let parentTask: Task | null | undefined;
  if (input.parent !== undefined) {
    parentTask = input.parent === null ? null : requireTask(ctx, input.parent);
  }
  if (parentTask && board && board.id !== parentTask.boardId) {
    throw new ServiceError("invalid", "board: a subtask follows its parent's board");
  }
  const targetBoardId = parentTask ? parentTask.boardId : (board?.id ?? current.boardId);
  let stageId: string | undefined;
  if (input.stage !== undefined) {
    if (parentTask) {
      throw new ServiceError("invalid", "stage: a subtask has no stage; move the parent instead");
    }
    stageId = resolveStage(ctx, targetBoardId, input.stage).id;
  }
  return { board, parentTask, targetBoardId, stageId };
}

export function registerTaskTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "list_tasks",
    {
      title: "List tasks",
      description:
        "Query tasks across boards with filters: board (id or key), stage (id or name; pass board when the name exists on several boards), label, status, priority, due range, free text, parent, waiting and needs_you. Pick tasks that are not waiting (waiting=false) when choosing work, and finish open dependencies first. Returns tasks with identifier, stage name, labels, needs_you, subtask progress and open_dependencies; each task also lists its open_questions and answers newer than your own last comment on that task. Use get_task for full detail.",
      inputSchema: z
        .object({
          board: boardRef.optional().describe("Filter by board id or key."),
          stage: stageRef.optional().describe("Filter by stage id or name."),
          label: labelRef.optional().describe("Filter by label id or name."),
          status: taskQuerySchema.shape.status.describe("Filter by open/done; defaults to all."),
          priority: taskQuerySchema.shape.priority,
          due_from: taskQuerySchema.shape.dueFrom.describe(
            "Only tasks due on or after this day (YYYY-MM-DD, local time).",
          ),
          due_to: taskQuerySchema.shape.dueTo.describe(
            "Only tasks due on or before this day (YYYY-MM-DD, local time).",
          ),
          q: taskQuerySchema.shape.q.describe("Case-insensitive text search over title and notes."),
          parent: z
            .string()
            .min(1)
            .describe('Only subtasks of this task id or identifier; use "none" for top-level tasks only.')
            .optional(),
          property: z.string().min(1).describe("Filter by property id or name on the board.").optional(),
          property_op: taskQuerySchema.shape.propertyOp.describe(
            "Property filter: equals (default), is_empty or is_not_empty.",
          ),
          property_value: taskQuerySchema.shape.propertyValue.describe(
            "Value for property equals; select types accept an option id or name.",
          ),
          sort_by_property: taskQuerySchema.shape.sortByProperty.describe(
            "Sort by a property id or name; empty values sort last.",
          ),
          sort_dir: taskQuerySchema.shape.sortDir.describe("Sort direction: asc (default) or desc."),
          waiting: z
            .boolean()
            .optional()
            .describe("Only tasks that are waiting on open dependencies (true) or ready (false)."),
          needs_you: z
            .boolean()
            .optional()
            .describe("Only tasks with an open question waiting on the owner (true) or none (false)."),
          limit: taskQuerySchema.shape.limit,
          offset: taskQuerySchema.shape.offset,
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const board = args.board !== undefined ? resolveBoard(ctx, args.board) : undefined;
        const stage = args.stage !== undefined ? resolveStage(ctx, board?.id, args.stage) : undefined;
        const labelId =
          args.label !== undefined ? resolveLabelIds(ctx, board?.id, [args.label])[0] : undefined;
        const parentTaskId =
          args.parent === undefined
            ? undefined
            : args.parent === "none"
              ? null
              : requireTask(ctx, args.parent).id;
        const query = taskQuerySchema.parse({
          boardId: board?.id,
          stageId: stage?.id,
          labelId,
          status: args.status,
          priority: args.priority,
          dueFrom: args.due_from,
          dueTo: args.due_to,
          q: args.q,
          parentTaskId,
          property: args.property,
          propertyOp: args.property_op,
          propertyValue: args.property_value,
          sortByProperty: args.sort_by_property,
          sortDir: args.sort_dir,
          waiting: args.waiting,
          needsYou: args.needs_you,
          limit: args.limit,
          offset: args.offset,
        });
        const { limit, offset, ...filters } = query;
        const result = listTasks(ctx, filters, { limit, offset });
        const stages = stageNamesFor(ctx, result.tasks);
        const propertyDefs = propertyDefsFor(ctx, result.tasks);
        const digests = agentQuestionDigests(
          ctx,
          result.tasks.map((task) => task.id),
          ctx.actor,
        );
        const digestIds = [...digests.values()].flatMap((digest) => [
          ...digest.openQuestions.map((comment) => comment.id),
          ...digest.answers.map((comment) => comment.id),
        ]);
        const digestMentions = loadCommentMentions(ctx, digestIds);
        const withMentions = (comment: QuestionRow) => ({
          ...comment,
          mentions: digestMentions.get(comment.id) ?? [],
        });
        return {
          tasks: result.tasks.map((task) => {
            const digest = digests.get(task.id);
            return {
              ...renderTask(ctx, task, stages, propertyDefs),
              open_questions: (digest?.openQuestions ?? []).map((comment) =>
                renderComment(withMentions(comment)),
              ),
              answers: (digest?.answers ?? []).map((comment) => renderComment(withMentions(comment))),
            };
          }),
          total: result.total,
          limit,
          offset,
        };
      }),
  );

  server.registerTool(
    "get_task",
    {
      title: "Get task",
      description:
        "Get one task by id or identifier (e.g. WEB-12), including its subtasks, depends_on, required_by, mentions, mentionedIn (up to 20 newest tasks whose notes or comments mention this task; mentionedInTotal is the full count), open_questions, answers newer than your own last comment, up to 5 recent comments and 10 recent activity entries. Write @WEB-12 in notes or comments to link another task. Use after list_tasks when you need notes, subtasks, dependencies or history; finish open dependencies before starting a waiting task.",
      inputSchema: z.object({ task: taskRef }).strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        const stages = stageNamesFor(ctx, [task]);
        const subtasks = listSubtasks(ctx, task.id);
        const totalComments = countComments(ctx, task.id);
        const commentLimit = 5;
        const comments = listComments(ctx, task.id, {
          limit: commentLimit,
          offset: Math.max(0, totalComments - commentLimit),
        });
        const activity = listActivity(ctx, { taskId: task.id, limit: 10 });
        const propertyDefs = propertyDefsFor(ctx, [task, ...subtasks]);
        const digest = agentQuestionDigests(ctx, [task.id], ctx.actor).get(task.id);
        const digestIds = [
          ...(digest?.openQuestions ?? []).map((comment) => comment.id),
          ...(digest?.answers ?? []).map((comment) => comment.id),
        ];
        const digestMentions = loadCommentMentions(ctx, digestIds);
        const withMentions = (comment: QuestionRow) => ({
          ...comment,
          mentions: digestMentions.get(comment.id) ?? [],
        });
        return {
          task: {
            ...renderTaskDetail(ctx, task, propertyDefs),
            mentionedIn: renderMentionedIn(listMentionedIn(ctx, task.id, { limit: 20 })),
            mentionedInTotal: countMentionedIn(ctx, task.id),
            open_questions: (digest?.openQuestions ?? []).map((comment) =>
              renderComment(withMentions(comment)),
            ),
            answers: (digest?.answers ?? []).map((comment) => renderComment(withMentions(comment))),
          },
          subtasks: subtasks.map((subtask) => renderTask(ctx, subtask, stages, propertyDefs)),
          comments: comments.map(renderComment),
          activity: activity.map((entry) => renderActivity(entry)),
        };
      }),
  );

  server.registerTool(
    "get_agent_prompt",
    {
      title: "Get agent prompt",
      description:
        "Get a ready-to-paste prompt for another agent to start on this task: fields, notes, subtasks, open dependencies, properties, latest comments, how to report back and a task link. The same text the Copy for agent action copies.",
      inputSchema: z.object({ task: taskRef }).strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        return { prompt: buildAgentPrompt(ctx, task.identifier) };
      }),
  );

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      description:
        "Create a task (or a subtask under parent). Accepts board by id or key, stage and labels by id or name (stage names need board when ambiguous), parent by identifier and depends_on tasks by id or identifier on the same board. Labels must already exist: use create_label first. Use list_boards/get_board first if unsure of names; pick tasks that are not waiting, finish open dependencies first, comment on progress as you work, and ask the owner a question when you need them.",
      inputSchema: z
        .object({
          title: taskCreateSchema.shape.title.describe("Task title; subtasks may be untitled."),
          notes: taskCreateSchema.shape.notes.describe("Markdown notes; write @WEB-12 to link another task."),
          board: boardRef.optional().describe("Board id or key; defaults to the default board."),
          stage: stageRef
            .optional()
            .describe("Stage id or name on the board; defaults to the board's first stage."),
          status: taskCreateSchema.shape.status,
          priority: taskCreateSchema.shape.priority,
          due_at: taskCreateSchema.shape.dueAt.describe("Due date (YYYY-MM-DD) or ISO instant with offset."),
          remind_offset: taskCreateSchema.shape.remindOffset.describe(
            "Minutes before due to remind; requires a due date.",
          ),
          recurrence: taskCreateSchema.shape.recurrence.describe("Recurrence rule; requires a due date."),
          parent: z
            .string()
            .min(1)
            .describe(
              "Parent task id or identifier (e.g. WEB-12); subtasks follow their parent's board and have no stage.",
            )
            .optional(),
          labels: z
            .array(labelRef)
            .max(200)
            .describe(
              "Labels to attach, by id or name on the task's board (must already exist; use create_label).",
            )
            .optional(),
          properties: propertyMapSchema
            .describe(
              'Property values keyed by property id or exact name; select types accept an option id or name (e.g. {"Area": "Backend"}). Null or "" clears a value.',
            )
            .optional(),
          depends_on: z
            .array(taskRef)
            .max(200)
            .describe("Tasks this task waits for, by id or identifier on the same board.")
            .optional(),
          position: taskCreateSchema.shape.position,
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const parentTask = args.parent !== undefined ? requireTask(ctx, args.parent) : undefined;
        let board = args.board !== undefined ? resolveBoard(ctx, args.board) : undefined;
        if (parentTask) {
          if (board && board.id !== parentTask.boardId) {
            throw new ServiceError("invalid", "board: a subtask follows its parent's board");
          }
          board = requireBoard(ctx, parentTask.boardId);
        }
        let stageId: string | undefined;
        if (args.stage !== undefined) {
          if (parentTask) {
            throw new ServiceError("invalid", "stage: a subtask has no stage; move the parent instead");
          }
          const stage = resolveStage(ctx, board?.id, args.stage);
          if (board && board.id !== stage.boardId) {
            throw new ServiceError("invalid", `stage: "${args.stage}" is not on that board`);
          }
          board = requireBoard(ctx, stage.boardId);
          stageId = stage.id;
        }
        let labelIds: string[] | undefined;
        if (args.labels !== undefined) {
          if (!board) {
            const defaultId = getDefaultBoardId(ctx);
            if (defaultId) board = requireBoard(ctx, defaultId);
          }
          if (!board) {
            if (args.labels.length) throw new ServiceError("not_found", "No board exists yet for labels");
            labelIds = [];
          } else {
            labelIds = resolveLabelIds(ctx, board.id, args.labels);
          }
        }
        const input = taskCreateSchema.parse({
          title: args.title,
          notes: args.notes,
          boardId: board?.id,
          stageId,
          status: args.status,
          priority: args.priority,
          dueAt: args.due_at,
          remindOffset: args.remind_offset,
          recurrence: args.recurrence,
          parentTaskId: parentTask?.id,
          position: args.position,
          labelIds,
          properties: args.properties,
          dependsOn: args.depends_on,
        });
        return { task: renderTaskDetail(ctx, createTask(ctx, input)) };
      }),
  );

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      description:
        "Edit a task's fields, move it between boards/stages/parents, or replace its labels. Only send the fields you mean to change; null clears nullable fields. When changing notes, pass the notes you started from as expected_notes: if they changed since, nothing is saved and the current notes are returned. Use add_depends_on/remove_depends_on to change dependencies without overwriting someone else's change, or depends_on to replace the full list; finish open dependencies first. Pass board when a stage name exists on several boards. Labels must already exist: use create_label first. Use complete_task/reopen_task for status changes. Comment on progress and ask the owner a question when you need them.",
      inputSchema: z
        .object({
          task: taskRef,
          title: taskPatchSchema.shape.title.describe("New title; null clears it."),
          notes: taskPatchSchema.shape.notes.describe(
            "New markdown notes; null clears them. Write @WEB-12 to link another task.",
          ),
          expected_notes: z
            .string()
            .max(200_000)
            .nullable()
            .optional()
            .describe(
              "The notes you started from; if the notes changed since, the edit is refused and the current notes are returned. Pass null when you started from empty notes.",
            ),
          priority: taskPatchSchema.shape.priority,
          due_at: taskPatchSchema.shape.dueAt.describe(
            "New due date (YYYY-MM-DD) or ISO instant; null clears it.",
          ),
          remind_offset: taskPatchSchema.shape.remindOffset.describe(
            "Minutes before due to remind; null clears it.",
          ),
          recurrence: taskPatchSchema.shape.recurrence.describe("Recurrence rule; null clears it."),
          parent: z
            .string()
            .min(1)
            .nullable()
            .describe("Parent task id or identifier; null makes the task top-level.")
            .optional(),
          board: boardRef.describe("Move to another board id or key.").optional(),
          stage: stageRef.describe("Move to a stage id or name.").optional(),
          labels: z
            .array(labelRef)
            .max(200)
            .describe(
              "Replace the task's labels, by id or name on its target board; [] clears them. Labels must already exist (use create_label).",
            )
            .optional(),
          properties: propertyMapSchema
            .describe(
              'Property values to change, keyed by property id or exact name; only the given keys change. Select types accept an option id or name; null or "" removes a value.',
            )
            .optional(),
          depends_on: z
            .array(taskRef)
            .max(200)
            .describe("Full replacement list of tasks this task waits for, by id or identifier.")
            .optional(),
          add_depends_on: z
            .array(taskRef)
            .max(200)
            .describe("Tasks to add to the dependency list, by id or identifier.")
            .optional(),
          remove_depends_on: z
            .array(taskRef)
            .max(200)
            .describe("Tasks to remove from the dependency list, by id or identifier.")
            .optional(),
          position: taskPatchSchema.shape.position,
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const current = requireTask(ctx, args.task);
        const target = resolveMoveTarget(ctx, current, {
          board: args.board,
          stage: args.stage,
          parent: args.parent,
        });
        const labelIds =
          args.labels !== undefined ? resolveLabelIds(ctx, target.targetBoardId, args.labels) : undefined;
        const patch = taskPatchSchema.parse({
          title: args.title,
          notes: args.notes,
          priority: args.priority,
          dueAt: args.due_at,
          remindOffset: args.remind_offset,
          recurrence: args.recurrence,
          parentTaskId:
            target.parentTask === undefined
              ? undefined
              : target.parentTask === null
                ? null
                : target.parentTask.id,
          boardId: target.board?.id,
          stageId: target.stageId,
          position: args.position,
          properties: args.properties,
          dependsOn: args.depends_on,
          addDependsOn: args.add_depends_on,
          removeDependsOn: args.remove_depends_on,
          expected: args.expected_notes !== undefined ? { notes: args.expected_notes } : undefined,
        });
        const updated = tx(ctx, () => {
          try {
            const next = updateTask(ctx, current.id, patch);
            return labelIds !== undefined ? setTaskLabels(ctx, current.id, labelIds) : next;
          } catch (err) {
            if (err instanceof ServiceError && err.code === "stale_write") {
              const task = err.details?.task as { notes?: string | null } | undefined;
              const notes = task?.notes ?? null;
              throw new ServiceError(
                "stale_write",
                `Notes changed since you read them; current notes: ${JSON.stringify(notes)}`,
                err.details,
              );
            }
            throw err;
          }
        });
        return { task: renderTaskDetail(ctx, updated) };
      }),
  );

  server.registerTool(
    "move_task",
    {
      title: "Move task",
      description:
        "Move a task between stages, boards or parents, and place it before/after a neighbour or at a position. Pass board when a stage name exists on several boards. Use update_task for ordinary field edits; moving to another board renumbers the task and drops its old labels and dependencies in both directions.",
      inputSchema: z
        .object({
          task: taskRef,
          board: boardRef.describe("Move to another board id or key.").optional(),
          stage: stageRef.describe("Move to a stage id or name on the target board.").optional(),
          parent: z
            .string()
            .min(1)
            .nullable()
            .describe("Move under this parent task id or identifier; null makes it top-level.")
            .optional(),
          position: taskMoveSchema.shape.position,
          before: z
            .string()
            .min(1)
            .describe("Place directly before this task id or identifier in the target list.")
            .optional(),
          after: z
            .string()
            .min(1)
            .describe("Place directly after this task id or identifier in the target list.")
            .optional(),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const current = requireTask(ctx, args.task);
        const target = resolveMoveTarget(ctx, current, {
          board: args.board,
          stage: args.stage,
          parent: args.parent,
        });
        const move = taskMoveSchema.parse({
          parentTaskId:
            target.parentTask === undefined
              ? undefined
              : target.parentTask === null
                ? null
                : target.parentTask.id,
          boardId: target.board?.id,
          stageId: target.stageId,
          position: args.position,
          beforeId: args.before,
          afterId: args.after,
        });
        return { task: renderTaskDetail(ctx, moveTask(ctx, current.id, move)) };
      }),
  );

  server.registerTool(
    "complete_task",
    {
      title: "Complete task",
      description:
        "Mark a task done, completing open subtasks by default. A recurring task spawns its next occurrence. Use this instead of update_task for completion; reopen_task undoes it.",
      inputSchema: z
        .object({
          task: taskRef,
          cascade: taskCompleteSchema.shape.cascade.describe("Also complete open subtasks (default true)."),
          at: taskCompleteSchema.shape.at.describe(
            "Completion time as an ISO instant with offset; defaults to now.",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        const result = completeTask(ctx, task.id, { cascade: args.cascade, at: args.at });
        const completed = result.completedIds.map((id) => getTask(ctx, id)?.identifier ?? id);
        return {
          completed,
          spawned: result.spawned ? renderTaskDetail(ctx, result.spawned) : null,
        };
      }),
  );

  server.registerTool(
    "reopen_task",
    {
      title: "Reopen task",
      description:
        "Reopen a completed task (and any extra ids a completion cascaded to). Use when work on a done task resumes.",
      inputSchema: z
        .object({
          task: taskRef,
          ids: taskReopenSchema.shape.ids.describe(
            "Additional task ids or identifiers to reopen (tasks a completion cascaded to).",
          ),
          undo_completion: taskReopenSchema.shape.undoCompletion.describe(
            "Also trash the next occurrence a recurring completion spawned, when untouched.",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        const reopened = reopenTask(ctx, task.id, args.ids, {
          undoCompletion: args.undo_completion,
        });
        const stages = stageNamesFor(ctx, reopened);
        const propertyDefs = propertyDefsFor(ctx, reopened);
        return { reopened: reopened.map((item) => renderTask(ctx, item, stages, propertyDefs)) };
      }),
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete task",
      description:
        "Move a task and its subtasks to the trash. Recoverable with restore_task; use complete_task when the work is actually done.",
      inputSchema: z.object({ task: taskRef }).strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        deleteTask(ctx, task.id);
        return { deleted: true, identifier: task.identifier };
      }),
  );

  server.registerTool(
    "restore_task",
    {
      title: "Restore task",
      description:
        "Restore a task (and everything trashed with it) from the trash. Use after delete_task when a task was removed by mistake.",
      inputSchema: z
        .object({
          task: taskRef.describe("Task id or identifier, including a task currently in the trash."),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const result = restoreTask(ctx, args.task);
        const restored = getTask(ctx, args.task);
        return { restored: result.restored, task: restored ? renderTaskDetail(ctx, restored) : null };
      }),
  );

  server.registerTool(
    "duplicate_task",
    {
      title: "Duplicate task",
      description:
        "Copy a task and its whole live subtree directly after the original, with the same labels and fresh identifiers.",
      inputSchema: z.object({ task: taskRef }).strict(),
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        const result = duplicateTask(ctx, task.id);
        return { task: renderTaskDetail(ctx, result.task), subtasks: result.subtasks };
      }),
  );

  server.registerTool(
    "move_task_to_day",
    {
      title: "Move task to day",
      description:
        "Move a task's due date to another local calendar day, keeping the wall-clock time of a timed task. Cannot move a completed task.",
      inputSchema: z
        .object({
          task: taskRef,
          day: moveTaskToDaySchema.shape.day.describe("New local day (YYYY-MM-DD)."),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        return { task: renderTaskDetail(ctx, moveTaskToDay(ctx, task.id, args.day)) };
      }),
  );
}
