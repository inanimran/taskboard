import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type Ctx,
  createProperty,
  deleteProperty,
  listProperties,
  propertyCreateSchema,
  propertyOptionInputSchema,
  propertyUpdateSchema,
  updateProperty,
} from "@taskboard/core";
import { z } from "zod";
import { renderProperty } from "../render";
import { resolveBoard, resolveProperty } from "../resolve";
import { boardRef, runTool } from "./shared";

export function registerPropertyTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "list_properties",
    {
      title: "List properties",
      description:
        "List a board's custom property definitions in display order (name, type, options, show_in_list).",
      inputSchema: z.object({ board: boardRef }).strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        return { properties: (await listProperties(ctx, board.id)).map(renderProperty) };
      }),
  );

  server.registerTool(
    "create_property",
    {
      title: "Create property",
      description:
        "Create a custom property on a board. Types: text, number, select, multi_select, date, checkbox, url. Select types take options in order with names and optional colors. At most 20 properties per board.",
      inputSchema: z
        .object({
          board: boardRef,
          name: propertyCreateSchema.shape.name.describe("Property name (unique on the board, max 60)."),
          type: propertyCreateSchema.shape.type.describe(
            "Value type: text, number, select, multi_select, date, checkbox or url.",
          ),
          options: z
            .array(propertyOptionInputSchema)
            .max(50)
            .optional()
            .describe("Choices for select/multi_select: [{ id?, name, color? }] in order."),
          show_in_list: propertyCreateSchema.shape.showInList.describe(
            "Whether the property is shown as a list column (default true).",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const input = propertyCreateSchema.parse({
          name: args.name,
          type: args.type,
          options: args.options,
          showInList: args.show_in_list,
        });
        return { property: renderProperty(await createProperty(ctx, board.id, input)) };
      }),
  );

  server.registerTool(
    "update_property",
    {
      title: "Update property",
      description:
        "Rename a custom property, replace its select options, or change show_in_list. Options are a full list by id/name; removing an option removes it from task values.",
      inputSchema: z
        .object({
          property: z.string().min(1).describe("Property id or name on the board."),
          board: boardRef.optional().describe("Board id or key."),
          name: propertyUpdateSchema.shape.name.describe("New property name."),
          options: z
            .array(propertyOptionInputSchema)
            .max(50)
            .optional()
            .describe(
              "Full replacement list of choices for select/multi_select; include existing ids to keep them.",
            ),
          show_in_list: propertyUpdateSchema.shape.showInList.describe(
            "Whether the property is shown as a list column.",
          ),
          position: propertyUpdateSchema.shape.position.describe("Optional display position."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const property = await resolveProperty(ctx, board?.id, args.property);
        const patch = propertyUpdateSchema.parse({
          name: args.name,
          options: args.options,
          showInList: args.show_in_list,
          position: args.position,
        });
        return { property: renderProperty(await updateProperty(ctx, property.id, patch)) };
      }),
  );

  server.registerTool(
    "delete_property",
    {
      title: "Delete property",
      description: "Delete a custom property and remove its values from every task on the board.",
      inputSchema: z
        .object({
          property: z.string().min(1).describe("Property id or name on the board."),
          board: boardRef.optional().describe("Board id or key."),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = args.board !== undefined ? await resolveBoard(ctx, args.board) : undefined;
        const property = await resolveProperty(ctx, board?.id, args.property);
        await deleteProperty(ctx, property.id);
        return { deleted: true, id: property.id, name: property.name };
      }),
  );
}
