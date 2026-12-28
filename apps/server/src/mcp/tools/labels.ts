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
      description: "Create a label on a board.",
      inputSchema: z
        .object({
          board: boardRef,
          name: labelCreateSchema.shape.name.describe("Label name (unique on the board)."),
          color: labelCreateSchema.shape.color.describe("Optional color."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const input = labelCreateSchema.parse({ name: args.name, color: args.color });
        return { label: renderLabel(await createLabel(ctx, board.id, input)) };
      }),
  );

  server.registerTool(
    "update_label",
    {
      title: "Update label",
      description: "Rename or recolor a label.",
      inputSchema: z
        .object({
          label: labelRef,
          board: boardRef.optional().describe("Board id or key."),
          name: labelUpdateSchema.shape.name.describe("New label name."),
          color: labelUpdateSchema.shape.color.describe("New color; null clears it."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const label = await resolveLabel(ctx, board?.id, args.label);
        const patch = labelUpdateSchema.parse({ name: args.name, color: args.color });
        return { label: renderLabel(await updateLabel(ctx, label.id, patch)) };
      }),
  );

  server.registerTool(
    "delete_label",
    {
      title: "Delete label",
      description: "Delete a label and remove it from every task on its board.",
      inputSchema: z
        .object({
          label: labelRef,
          board: boardRef.optional().describe("Board id or key."),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const label = await resolveLabel(ctx, board?.id, args.label);
        await deleteLabel(ctx, label.id);
        return { deleted: true, id: label.id, name: label.name };
      }),
  );
}
