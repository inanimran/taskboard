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
        "List a board's custom property definitions in display order (name, type, options, show_in_list). Use get_board to also see stages and labels.",
      inputSchema: z.object({ board: boardRef }).strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        return { properties: listProperties(ctx, board.id).map(renderProperty) };
      }),
  );

  server.registerTool(
    "create_property",
    {
      title: "Create property",
      description:
        "Create a custom property on a board. Types: text, number, select, multi_select, date, checkbox, url (the type cannot change later). Select types take options in order with names and optional colors. At most 20 properties per board.",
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
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        const input = propertyCreateSchema.parse({
          name: args.name,
          type: args.type,
          options: args.options,
          showInList: args.show_in_list,
        });
        return { property: renderProperty(createProperty(ctx, board.id, input)) };
      }),
  );

  server.registerTool(
    "update_property",
    {
      title: "Update property",
      description:
        "Rename a custom property, replace its select options, or change show_in_list. The type cannot change. Options are a full list by id/name; removing an option removes it from task values. Pass board when a property name exists on several boards.",
      inputSchema: z
        .object({
          property: z.string().min(1).describe("Property id or name on the board."),
          board: boardRef
            .optional()
            .describe("Board id or key; needed when the property name exists on several boards."),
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
      runTool(() => {
        const board = args.board !== undefined ? resolveBoard(ctx, args.board) : undefined;
        const property = resolveProperty(ctx, board?.id, args.property);
        const patch = propertyUpdateSchema.parse({
          name: args.name,
          options: args.options,
          showInList: args.show_in_list,
          position: args.position,
        });
        return { property: renderProperty(updateProperty(ctx, property.id, patch)) };
      }),
  );

  server.registerTool(
    "delete_property",
    {
      title: "Delete property",
      description:
        "Delete a custom property and remove its values from every task on the board. Pass board when a property name exists on several boards.",
      inputSchema: z
        .object({
          property: z.string().min(1).describe("Property id or name on the board."),
          board: boardRef
            .optional()
            .describe("Board id or key; needed when the property name exists on several boards."),
        })
        .strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(() => {
        const board = args.board !== undefined ? resolveBoard(ctx, args.board) : undefined;
        const property = resolveProperty(ctx, board?.id, args.property);
        deleteProperty(ctx, property.id);
        return { deleted: true, id: property.id, name: property.name };
      }),
  );
}
