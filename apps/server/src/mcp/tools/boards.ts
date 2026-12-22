import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  archiveBoard,
  boardCreateSchema,
  boardUpdateSchema,
  type Ctx,
  createBoard,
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
        "List boards (projects/areas) with their key, task counts and default/starred state. Call this first to discover board ids and keys; pass include_archived to see archived boards too.",
      inputSchema: z
        .object({
          include_archived: z.boolean().optional().describe("Include archived boards (default false)."),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const boards = listBoards(ctx, { includeArchived: args.include_archived });
        return { boards: boards.map((board) => renderBoard(board, board)) };
      }),
  );

  server.registerTool(
    "get_board",
    {
      title: "Get board",
      description:
        "Get one board with its stages (kanban columns) and labels. Use when you need the stage or label names available on a board before creating or filtering tasks.",
      inputSchema: z.object({ board: boardRef }).strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        const counts = listBoards(ctx, { includeArchived: true }).find((item) => item.id === board.id);
        return {
          board: renderBoard(board, counts),
          stages: listStages(ctx, board.id).map(renderStage),
          labels: listLabels(ctx, board.id).map(renderLabel),
          properties: listProperties(ctx, board.id).map(renderProperty),
        };
      }),
  );

  server.registerTool(
    "create_board",
    {
      title: "Create board",
      description:
        "Create a board with stages (default Backlog, Doing, Done). Use when starting a new project or area; the key is derived from the name when omitted and is never reused.",
      inputSchema: z
        .object({
          name: boardCreateSchema.shape.name.describe("Board name."),
          description: boardCreateSchema.shape.description.describe("Optional description."),
          key: boardCreateSchema.shape.key.describe(
            "Optional 2-5 character key such as WEB; derived from the name when omitted.",
          ),
          stages: boardCreateSchema.shape.stages.describe(
            "Optional stage names in order; defaults to Backlog, Doing, Done.",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const board = createBoard(ctx, boardCreateSchema.parse(args));
        return { board: renderBoard(board), stages: board.stages.map(renderStage) };
      }),
  );

  server.registerTool(
    "update_board",
    {
      title: "Update board",
      description:
        "Rename or re-key a board, change its description, or star/unstar it. Use get_board first if you need its current fields.",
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
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        const patch = boardUpdateSchema.parse({
          name: args.name,
          description: args.description,
          key: args.key,
          starred: args.starred,
        });
        return { board: renderBoard(updateBoard(ctx, board.id, patch)) };
      }),
  );

  server.registerTool(
    "archive_board",
    {
      title: "Archive board",
      description:
        "Archive a board so it is hidden from active lists without deleting its stages, tasks or labels. The default board cannot be archived; make another board the default first. Use unarchive_board to bring it back.",
      inputSchema: z.object({ board: boardRef }).strict(),
    },
    (args) =>
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        return { board: renderBoard(archiveBoard(ctx, board.id, true)) };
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
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        return { board: renderBoard(archiveBoard(ctx, board.id, false)) };
      }),
  );

  server.registerTool(
    "delete_board",
    {
      title: "Delete board",
      description:
        "Move a board and its stages, tasks and comments to the trash (recoverable with restore_trash). The default board cannot be deleted; make another board the default first.",
      inputSchema: z.object({ board: boardRef }).strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        const deleted = deleteBoard(ctx, board.id);
        return { deleted, board: renderBoard(board) };
      }),
  );

  server.registerTool(
    "set_default_board",
    {
      title: "Set default board",
      description:
        "Make a board the default, used for quick-add and for tasks created without a board. Exactly one board is the default.",
      inputSchema: z.object({ board: boardRef }).strict(),
    },
    (args) =>
      runTool(() => {
        const board = resolveBoard(ctx, args.board);
        return { board: renderBoard(setDefaultBoard(ctx, board.id)) };
      }),
  );
}
