import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  bulkUpdateSchema,
  bulkUpdateTasks,
  type Ctx,
  calendarQuerySchema,
  calendarTasks,
  countActivity,
  dayKey,
  getTask,
  homeQuerySchema,
  homeTaskGroups,
  listActivity,
  listTrash,
  paginationSchema,
  restoreBatch,
  ServiceError,
  snapshot,
  trashQuerySchema,
  undoBatch,
} from "@taskboard/core";
import { z } from "zod";
import { propertyDefsFor, renderActivity, renderTask, renderTrashItem, stageNamesFor } from "../render";
import {
  requireTask,
  resolveAssignee,
  resolveAssigneeId,
  resolveBoard,
  resolveLabelIds,
  resolveStage,
} from "../resolve";
import { boardRef, labelRef, runTool, stageRef, taskRef, workspaceOf } from "./shared";

export function registerMiscTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "list_activity",
    {
      title: "List activity",
      description:
        "List recent activity (newest first) for one task or one board, including field changes, comments and batch operations. Pass exactly one of task or board; use get_task for a task summary with activity.",
      inputSchema: z
        .object({
          task: taskRef.optional(),
          board: boardRef.optional(),
          limit: paginationSchema.shape.limit,
          offset: paginationSchema.shape.offset,
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const task = args.task !== undefined ? await requireTask(ctx, args.task) : undefined;
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        if ((task && board) || (!task && !board)) {
          throw new ServiceError("invalid", "Pass exactly one of task or board");
        }
        const scope = { ...(task ? { taskId: task.id } : {}), ...(board ? { boardId: board.id } : {}) };
        const { entries, total } = await snapshot(ctx, async (ctx) => ({
          entries: await listActivity(ctx, {
            ...scope,
            limit: args.limit,
            offset: args.offset,
          }),
          total: await countActivity(ctx, scope),
        }));
        const identifiers = new Map<string, string>();
        for (const id of new Set(
          entries.map((entry) => entry.taskId).filter((id): id is string => Boolean(id)),
        )) {
          const found = await getTask(ctx, id, { includeTrashed: true });
          if (found) identifiers.set(id, found.identifier);
        }
        return {
          activity: entries.map((entry) => renderActivity(entry, identifiers)),
          total,
          limit: args.limit,
          offset: args.offset,
        };
      }),
  );

  server.registerTool(
    "bulk_update_tasks",
    {
      title: "Bulk update tasks",
      description:
        "Apply the same change to many tasks in one atomic batch and return a batch id that undo_batch can revert. Supports completion, reopening, board/stage moves, assignee, due/reminder/recurrence/priority, labels, dependencies, and trash; use dry_run to preview counts. complete, reopen and delete each replace every other field: send one of them alone, not combined with each other or other fields.",
      inputSchema: z
        .object({
          tasks: z.array(taskRef).min(1).max(5000).describe("Task ids or identifiers to update."),
          complete: bulkUpdateSchema.shape.complete.describe("Mark the tasks (and their subtasks) done."),
          reopen: bulkUpdateSchema.shape.reopen.describe("Reopen the tasks."),
          board: boardRef.describe("Move top-level tasks to another board.").optional(),
          stage: stageRef.describe("Move top-level tasks to a stage id or name.").optional(),
          assignee: z
            .string()
            .min(1)
            .nullable()
            .optional()
            .describe('Set the assignee: username, user id, or "me" (the key owner); null unassigns.'),
          due_at: bulkUpdateSchema.shape.dueAt.describe(
            "Set the due date (YYYY-MM-DD or ISO instant); null clears it.",
          ),
          remind_offset: bulkUpdateSchema.shape.remindOffset.describe(
            "Set reminder minutes before due; null clears it.",
          ),
          recurrence: bulkUpdateSchema.shape.recurrence.describe("Set the recurrence rule; null clears it."),
          priority: bulkUpdateSchema.shape.priority,
          add_labels: z.array(labelRef).max(200).describe("Labels to add, by id or name.").optional(),
          remove_labels: z.array(labelRef).max(200).describe("Labels to remove, by id or name.").optional(),
          depends_on: z
            .array(taskRef)
            .max(200)
            .describe("Full replacement list of tasks to wait for, by id or identifier.")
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
          delete: bulkUpdateSchema.shape.delete.describe("Move the tasks to the trash."),
          dry_run: bulkUpdateSchema.shape.dryRun.describe("Report what would change without writing."),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const stageId =
          args.stage !== undefined ? (await resolveStage(ctx, board?.id, args.stage)).id : undefined;
        const addLabelIds =
          args.add_labels !== undefined ? await resolveLabelIds(ctx, board?.id, args.add_labels) : undefined;
        const removeLabelIds =
          args.remove_labels !== undefined
            ? await resolveLabelIds(ctx, board?.id, args.remove_labels)
            : undefined;
        const assigneeId = await resolveAssigneeId(ctx, args.assignee);
        const parsed = bulkUpdateSchema.parse({
          ids: args.tasks,
          complete: args.complete,
          reopen: args.reopen,
          stageId,
          boardId: board?.id,
          assigneeId,
          dueAt: args.due_at,
          remindOffset: args.remind_offset,
          recurrence: args.recurrence,
          priority: args.priority,
          addLabelIds,
          removeLabelIds,
          dependsOn: args.depends_on,
          addDependsOn: args.add_depends_on,
          removeDependsOn: args.remove_depends_on,
          delete: args.delete,
          dryRun: args.dry_run,
        });
        const { ids, dryRun, ...patch } = parsed;
        return await bulkUpdateTasks(ctx, ids, patch, { dryRun });
      }),
  );

  server.registerTool(
    "undo_batch",
    {
      title: "Undo batch",
      description:
        "Undo a bulk_update_tasks batch, restoring previous values of fields that have not changed since. Returns how many tasks were restored and which were skipped.",
      inputSchema: z
        .object({
          batch_id: z.string().min(1).describe("Batch id returned by bulk_update_tasks."),
        })
        .strict(),
    },
    (args) => runTool(() => undoBatch(ctx, args.batch_id)),
  );

  server.registerTool(
    "home",
    {
      title: "Home overview",
      description:
        "Read the cross-board home view for the person who owns your API key plus unassigned tasks: overdue, due_today, upcoming (next 7 days), undated top-level tasks (newest 20) and tasks completed today (newest 20), with true totals per group in counts, plus the workspace, today (YYYY-MM-DD), the time zone and who the key belongs to. Use when planning the day or finding what needs attention.",
      inputSchema: z
        .object({
          as_of: homeQuerySchema.shape.asOf.describe(
            "Evaluate the home view at this ISO instant; defaults to now.",
          ),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const asOf = args.as_of ? new Date(args.as_of) : ctx.now();
        const groups = await homeTaskGroups(ctx, asOf);
        const owner = await resolveAssignee(ctx, "me");
        const all = [
          ...groups.overdue,
          ...groups.today,
          ...groups.upcoming,
          ...groups.noDate,
          ...groups.doneToday,
          ...groups.assignedToYou,
        ];
        const stages = await stageNamesFor(ctx, all);
        const propertyDefs = await propertyDefsFor(ctx, all);
        const render = async (task: (typeof all)[number]) => ({
          ...(await renderTask(ctx, task, stages, propertyDefs)),
          board: task.boardName,
          ...(task.parentTitle ? { parent: task.parentTitle } : {}),
        });
        return {
          workspace: workspaceOf(ctx),
          overdue: await Promise.all(groups.overdue.map(render)),
          due_today: await Promise.all(groups.today.map(render)),
          upcoming: await Promise.all(groups.upcoming.map(render)),
          no_date: await Promise.all(groups.noDate.map(render)),
          done_today: await Promise.all(groups.doneToday.map(render)),
          assigned_to_you: await Promise.all(groups.assignedToYou.map(render)),
          counts: {
            overdue: groups.counts.overdue,
            today: groups.counts.today,
            upcoming: groups.counts.upcoming,
            no_date: groups.counts.noDate,
            done_today: groups.counts.doneToday,
            assigned_to_you: groups.counts.assignedToYou,
          },
          ...(owner.kind === "user" ? { owner: owner.username } : {}),
          today: dayKey(asOf, ctx.tz),
          timezone: ctx.tz,
        };
      }),
  );

  server.registerTool(
    "calendar",
    {
      title: "Calendar",
      description:
        'List tasks due in an inclusive date range (at most 400 days), ordered by day and time, optionally filtered by assignee (username, user id, "me" / "owner" or "unassigned"). Use for schedule views; use home for the overdue/today/upcoming summary.',
      inputSchema: z
        .object({
          from: calendarQuerySchema.shape.from.describe("First day (YYYY-MM-DD), inclusive."),
          to: calendarQuerySchema.shape.to.describe("Last day (YYYY-MM-DD), inclusive."),
          assignee: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Only tasks assigned to this username, user id, "me" / "owner" (the key owner), or "unassigned".',
            ),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const assignee =
          args.assignee !== undefined
            ? await resolveAssignee(ctx, args.assignee, { allowDisabled: true, allowUnassigned: true })
            : undefined;
        const assigneeId =
          assignee === undefined ? undefined : assignee.kind === "unassigned" ? "unassigned" : assignee.id;
        const tasks = await calendarTasks(ctx, args.from, args.to, { assigneeId });
        const stages = await stageNamesFor(ctx, tasks);
        const propertyDefs = await propertyDefsFor(ctx, tasks);
        const rendered = [];
        for (const task of tasks) {
          rendered.push({
            ...(await renderTask(ctx, task, stages, propertyDefs)),
            day: task.day,
            at: task.at,
          });
        }
        return { from: args.from, to: args.to, tasks: rendered };
      }),
  );

  server.registerTool(
    "list_trash",
    {
      title: "List trash",
      description:
        "List trashed boards, stages, tasks, comments and attachments newest first, with their batch_id. Optionally filter by type.",
      inputSchema: z
        .object({
          type: trashQuerySchema.shape.type.describe(
            "Only entries of this type (board, stage, task, comment, attachment).",
          ),
          limit: trashQuerySchema.shape.limit,
          offset: trashQuerySchema.shape.offset,
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const query = trashQuerySchema.parse({
          type: args.type,
          limit: args.limit,
          offset: args.offset,
        });
        const result = await listTrash(ctx, query);
        return {
          items: result.items.map(renderTrashItem),
          total: result.total,
          limit: query.limit,
          offset: query.offset,
        };
      }),
  );

  server.registerTool(
    "restore_trash",
    {
      title: "Restore trash",
      description:
        "Restore one trash batch (the root and everything trashed with it) by its batch_id from list_trash. A standalone child refuses while its parent is still in the trash.",
      inputSchema: z
        .object({
          batch_id: z.string().min(1).describe("Batch id from list_trash (e.g. task:<id> or board:<id>)."),
        })
        .strict(),
    },
    (args) => runTool(() => restoreBatch(ctx, args.batch_id)),
  );
}
