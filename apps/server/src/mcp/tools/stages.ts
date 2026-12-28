import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type Ctx,
  createStage,
  deleteStage,
  reorderStages,
  stageCreateSchema,
  stageUpdateSchema,
  updateStage,
} from "@taskboard/core";
import { z } from "zod";
import { renderStage } from "../render";
import { resolveBoard, resolveStage } from "../resolve";
import { boardRef, runTool, stageRef } from "./shared";

export function registerStageTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "create_stage",
    {
      title: "Create stage",
      description: "Add a kanban column (stage) to a board. Stages are ordered by position.",
      inputSchema: z
        .object({
          board: boardRef,
          name: stageCreateSchema.shape.name.describe("Stage name (e.g. Review)."),
          color: stageCreateSchema.shape.color.describe("Optional color."),
          position: stageCreateSchema.shape.position.describe("Optional sort position; defaults to the end."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const input = stageCreateSchema.parse({
          name: args.name,
          color: args.color,
          position: args.position,
        });
        return { stage: renderStage(await createStage(ctx, board.id, input)) };
      }),
  );

  server.registerTool(
    "update_stage",
    {
      title: "Update stage",
      description: "Rename or recolor a stage. Use reorder_stages to change column order.",
      inputSchema: z
        .object({
          stage: stageRef,
          board: boardRef.optional().describe("Board id or key."),
          name: stageUpdateSchema.shape.name.describe("New stage name."),
          color: stageUpdateSchema.shape.color.describe("New color; null clears it."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const stage = await resolveStage(ctx, board?.id, args.stage);
        const patch = stageUpdateSchema.parse({ name: args.name, color: args.color });
        return { stage: renderStage(await updateStage(ctx, stage.id, patch)) };
      }),
  );

  server.registerTool(
    "delete_stage",
    {
      title: "Delete stage",
      description:
        "Delete a stage after moving its tasks to another stage on the same board (move_to; defaults to the first remaining stage). The last stage of a board cannot be deleted; undo with undo_batch using the returned batch_id.",
      inputSchema: z
        .object({
          stage: stageRef,
          board: boardRef.optional().describe("Board id or key."),
          move_to: stageRef
            .optional()
            .describe(
              "Stage id or name on the same board to move tasks to; defaults to the first remaining stage.",
            ),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const stage = await resolveStage(ctx, board?.id, args.stage);
        const moveTo =
          args.move_to !== undefined ? (await resolveStage(ctx, stage.boardId, args.move_to)).id : undefined;
        const result = await deleteStage(ctx, stage.id, { moveTo });
        return {
          deleted: result.deleted,
          moved_tasks: result.movedTasks,
          moved_tasks_to: result.movedTasksTo,
          batch_id: result.batchId,
        };
      }),
  );

  server.registerTool(
    "reorder_stages",
    {
      title: "Reorder stages",
      description:
        "Set the column order of a board's stages. Pass every live stage of the board exactly once, by id or name, in the desired order.",
      inputSchema: z
        .object({
          board: boardRef,
          stages: z
            .array(stageRef)
            .min(1)
            .max(500)
            .describe("Stage ids or names in the new order; must contain every live stage exactly once."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const ids: string[] = [];
        for (const ref of args.stages) ids.push((await resolveStage(ctx, board.id, ref)).id);
        return { stages: (await reorderStages(ctx, board.id, ids)).map(renderStage) };
      }),
  );
}
