import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  archiveBoard,
  boardCreateSchema,
  boardUpdateSchema,
  type Ctx,
  createBoard,
  dayKey,
  deleteBoard,
  listBoards,
  listLabels,
  listProperties,
  listStages,
  setDefaultBoard,
  updateBoard,
} from "@taskboard/core";
import { z } from "zod";
import { renderBoard, renderLabel, renderProperty, renderStage } from "../render";
import { resolveBoard } from "../resolve";
import { boardRef, runTool } from "./shared";

export function registerBoardTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "list_boards",
    {
      title: "List boards",
      description:
        "List boards (projects/areas) with key, task counts, default/starred state, today (YYYY-MM-DD) and the owner's timezone. Pass include_archived to see archived boards too.",
      inputSchema: z
        .object({
          include_archived: z.boolean().optional().describe("Include archived boards (default false)."),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const boards = await listBoards(ctx, { includeArchived: args.include_archived });
        return {
          boards: boards.map((board) => renderBoard(board, board)),
          today: dayKey(ctx.now(), ctx.tz),
          timezone: ctx.tz,
        };
      }),
  );

  server.registerTool(
    "get_board",
    {
      title: "Get board",
      description: "Get one board with its stages (kanban columns), labels and properties.",
      inputSchema: z.object({ board: boardRef }).strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const counts = (await listBoards(ctx, { includeArchived: true })).find(
          (item) => item.id === board.id,
        );
        return {
          board: renderBoard(board, counts),
          stages: (await listStages(ctx, board.id)).map(renderStage),
          labels: (await listLabels(ctx, board.id)).map(renderLabel),
          properties: (await listProperties(ctx, board.id)).map(renderProperty),
        };
      }),
  );

  server.registerTool(
    "create_board",
    {
      title: "Create board",
      description:
        "Create a board. Without stages it gets the default stages from Settings. The key is derived from the name when omitted and is never reused.",
      inputSchema: z
        .object({
          name: boardCreateSchema.shape.name.describe("Board name."),
          description: boardCreateSchema.shape.description.describe("Optional description."),
          key: boardCreateSchema.shape.key.describe(
            "Optional 2-5 character key such as WEB; derived from the name when omitted.",
          ),
          stages: boardCreateSchema.shape.stages.describe(
            "Optional stage names in order; defaults to the default stages from Settings.",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await createBoard(ctx, boardCreateSchema.parse(args));
        return { board: renderBoard(board), stages: board.stages.map(renderStage) };
      }),
  );

  server.registerTool(
    "update_board",
    {
      title: "Update board",
      description: "Rename or re-key a board, change its description, or star/unstar it.",
      inputSchema: z
        .object({
          board: boardRef,
          name: boardUpdateSchema.shape.name.describe("New board name."),
          description: boardUpdateSchema.shape.description.describe("New description."),
          key: boardUpdateSchema.shape.key.describe("New 2-5 character key; old keys stay retired."),
          starred: boardUpdateSchema.shape.starred.describe("Star or unstar the board."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const patch = boardUpdateSchema.parse({
          name: args.name,
          description: args.description,
          key: args.key,
          starred: args.starred,
        });
        return { board: renderBoard(await updateBoard(ctx, board.id, patch)) };
      }),
  );

  server.registerTool(
    "archive_board",
    {
      title: "Archive board",
      description:
        "Archive a board so it is hidden from active lists without deleting its stages, tasks or labels. Use unarchive_board to bring it back.",
      inputSchema: z.object({ board: boardRef }).strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        return { board: renderBoard(await archiveBoard(ctx, board.id, true)) };
      }),
  );

  server.registerTool(
    "unarchive_board",
    {
      title: "Unarchive board",
      description: "Bring an archived board back into active lists and task queries.",
      inputSchema: z.object({ board: boardRef }).strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        return { board: renderBoard(await archiveBoard(ctx, board.id, false)) };
      }),
  );

  server.registerTool(
    "delete_board",
    {
      title: "Delete board",
      description: "Move a board and its stages, tasks and comments to the trash.",
      inputSchema: z.object({ board: boardRef }).strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        const deleted = await deleteBoard(ctx, board.id);
        return { deleted, board: renderBoard(board) };
      }),
  );

  server.registerTool(
    "set_default_board",
    {
      title: "Set default board",
      description:
        "Make a board the default for quick-add and tasks created without a board; exactly one board is the default.",
      inputSchema: z.object({ board: boardRef }).strict(),
    },
    (args) =>
      runTool(async () => {
        const board = await resolveBoard(ctx, args.board);
        return { board: renderBoard(await setDefaultBoard(ctx, board.id)) };
      }),
  );
}
