import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type Ctx,
  commentCreateSchema,
  commentUpdateSchema,
  countComments,
  createComment,
  deleteComment,
  listComments,
  paginationSchema,
  updateComment,
} from "@taskboard/core";
import { z } from "zod";
import { renderComment } from "../render";
import { requireTask } from "../resolve";
import { runTool, taskRef } from "./shared";

const commentRef = z.string().min(1).describe("Comment id (from list_comments or get_task).");

export function registerCommentTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "add_comment",
    {
      title: "Add comment",
      description:
        "Add a comment to a task to record progress, findings or handoff notes for the owner or other agents. Write @WEB-12 in the comment to link another task. Use get_task or list_comments to read the discussion. Set needs_answer true only when you cannot go on: ask one clear question, then continue with other work; look for the answer before resuming.",
      inputSchema: z
        .object({
          task: taskRef,
          body: commentCreateSchema.shape.body.describe(
            "Comment text (markdown); write @WEB-12 to link another task.",
          ),
          needs_answer: z
            .boolean()
            .optional()
            .describe(
              "Mark this comment as a question for the owner. Ask only when you cannot go on: one clear question, then continue with other work; look for the answer before resuming.",
            ),
        })
        .strict(),
    },
    (args) =>
      runTool(() => ({
        comment: renderComment(createComment(ctx, args.task, args.body, { needsAnswer: args.needs_answer })),
      })),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List comments",
      description:
        "List a task's comments oldest first. Use get_task for the most recent comments alongside subtasks and activity.",
      inputSchema: z
        .object({
          task: taskRef,
          limit: paginationSchema.shape.limit,
          offset: paginationSchema.shape.offset,
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(() => {
        const task = requireTask(ctx, args.task);
        const comments = listComments(ctx, task.id, { limit: args.limit, offset: args.offset });
        const total = countComments(ctx, task.id);
        return {
          comments: comments.map(renderComment),
          total,
          limit: args.limit,
          offset: args.offset,
        };
      }),
  );

  server.registerTool(
    "update_comment",
    {
      title: "Update comment",
      description:
        "Edit the body of a comment you authored; write @WEB-12 to link another task. Only the author may edit their comment.",
      inputSchema: z
        .object({
          comment: commentRef,
          body: commentUpdateSchema.shape.body.describe(
            "New comment text (markdown); write @WEB-12 to link another task.",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(() => {
        const { body } = commentUpdateSchema.parse({ body: args.body });
        return { comment: renderComment(updateComment(ctx, args.comment, body)) };
      }),
  );

  server.registerTool(
    "delete_comment",
    {
      title: "Delete comment",
      description:
        "Move a comment to the trash. Recoverable with restore_trash or the comment restore route.",
      inputSchema: z.object({ comment: commentRef }).strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(() => {
        const deleted = deleteComment(ctx, args.comment);
        return { deleted, id: args.comment };
      }),
  );
}
