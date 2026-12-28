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
  snapshot,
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
        "Add a comment to a task to record progress, findings or handoff notes for the owner or other agents. Set needs_answer true to ask the owner, with suggested_answers: up to 4 short answers the owner can pick with one tap. The owner can still write their own. The answer arrives as a normal owner comment with that text. Use get_task or list_comments to read the discussion.",
      inputSchema: z
        .object({
          task: taskRef,
          body: commentCreateSchema.shape.body.describe("Comment text (markdown)."),
          needs_answer: z.boolean().optional().describe("Mark this comment as a question for the owner."),
          suggested_answers: commentCreateSchema.shape.suggestedAnswers.describe(
            "Up to 4 short answers the owner can pick with one tap. Only with needs_answer.",
          ),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => ({
        comment: renderComment(
          await createComment(ctx, args.task, args.body, {
            needsAnswer: args.needs_answer,
            suggestedAnswers: args.suggested_answers,
          }),
        ),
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
      runTool(async () => {
        const { comments, total } = await snapshot(ctx, async (ctx) => {
          const task = await requireTask(ctx, args.task);
          return {
            comments: await listComments(ctx, task.id, { limit: args.limit, offset: args.offset }),
            total: await countComments(ctx, task.id),
          };
        });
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
      description: "Edit the body of a comment you authored. Only the author may edit their comment.",
      inputSchema: z
        .object({
          comment: commentRef,
          body: commentUpdateSchema.shape.body.describe("New comment text (markdown)."),
        })
        .strict(),
    },
    (args) =>
      runTool(async () => {
        const { body } = commentUpdateSchema.parse({ body: args.body });
        return { comment: renderComment(await updateComment(ctx, args.comment, body)) };
      }),
  );

  server.registerTool(
    "delete_comment",
    {
      title: "Delete comment",
      description:
        "Move a comment to the trash. An agent can delete only its own comments (same owner and label). A person can delete their own comments, and owners and admins can delete comments written by accounts below them.",
      inputSchema: z.object({ comment: commentRef }).strict(),
      annotations: { destructiveHint: true },
    },
    (args) =>
      runTool(async () => {
        const deleted = await deleteComment(ctx, args.comment);
        return { deleted, id: args.comment };
      }),
  );
}
