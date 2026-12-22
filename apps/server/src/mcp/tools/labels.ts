import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type Ctx,
  createLabel,
  deleteLabel,
  labelCreateSchema,
  labelUpdateSchema,
  updateLabel,
} from "@taskboard/core";
import { z } from "zod";
import { renderLabel } from "../render";
import { resolveBoard, resolveLabel } from "../resolve";
import { boardRef, labelRef, runTool } from "./shared";

export function registerLabelTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "create_label",
    {
      title: "Create label",
      description:
        "Create a label on a board. Labels are per board; create_label before attaching a new label to a task (create_task/update_task do not auto-create labels).",
      inputSchema: z
        .object({
          board: boardRef,
          name: labelCreateSchema.shape.name.describe("Label name (unique on the board)."),
          color: labelCreateSchema.shape.color.describe("Optional color."),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        const input = labelCreateSchema.parse({ name: args.name, color: args.color });
        return { label: renderLabel(createLabel(ctx, board.id, input)) };
      }),
  );

  server.registerTool(
    "update_label",
    {
      title: "Update label",
      description: "Rename or recolor a label. Pass board when a label name exists on several boards.",
      inputSchema: z
        .object({
          label: labelRef,
          board: boardRef
            .optional()
            .describe("Board id or key; needed when the label name exists on several boards."),
          name: labelUpdateSchema.shape.name.describe("New label name."),
          color: labelUpdateSchema.shape.color.describe("New color; null clears it."),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const board = args.board !== undefined ? resolveBoard(ctx, args.board) : undefined;
        const label = resolveLabel(ctx, board?.id, args.label);
        const patch = labelUpdateSchema.parse({ name: args.name, color: args.color });
        return { label: renderLabel(updateLabel(ctx, label.id, patch)) };
      }),
  );

  server.registerTool(
    "delete_label",
    {
      title: "Delete label",
      description:
        "Delete a label and remove it from every task on its board. Pass board when a label name exists on several boards.",
      inputSchema: z
        .object({
          label: labelRef,
          board: boardRef
            .optional()
            .describe("Board id or key; needed when the label name exists on several boards."),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(() => {
        const board = args.board !== undefined ? resolveBoard(ctx, args.board) : undefined;
        const label = resolveLabel(ctx, board?.id, args.label);
        deleteLabel(ctx, label.id);
        return { deleted: true, id: label.id, name: label.name };
      }),
  );
}
