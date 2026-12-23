import {
  commentCreateSchema,
  commentUpdateSchema,
  countComments,
  createComment,
  deleteComment,
  dismissQuestion,
  getComment,
  listComments,
  paginationSchema,
  resolveTaskId,
  restoreComment,
  undoDismissQuestion,
  updateComment,
  withIdempotency,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseIdempotencyKey, parseQuery, requireSession } from "../http";

export const commentRoutes = new Hono<AppEnv>();

commentRoutes.get("/tasks/:idOrKey/comments", (c) => {
  const page = parseQuery(c, paginationSchema);
  const idOrKey = c.req.param("idOrKey");
  const comments = listComments(c.get("ctx"), idOrKey, page);
  const total = countComments(c.get("ctx"), idOrKey);
  return c.json({ comments, total });
});

commentRoutes.post("/tasks/:idOrKey/comments", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, commentCreateSchema);
  const { body, needsAnswer, suggestedAnswers } = input;
  const ctx = c.get("ctx");
  const taskRef = c.req.param("idOrKey");
  const create = () => createComment(ctx, taskRef, body, { needsAnswer, suggestedAnswers });
  if (idempotencyKey === undefined) return c.json(create(), 201);
  const created = withIdempotency(
    ctx,
    {
      key: idempotencyKey,
      kind: "comment",
      request: {
        taskId: resolveTaskId(ctx, taskRef),
        body,
        needsAnswer: Boolean(needsAnswer),
        suggestedAnswers: suggestedAnswers ?? null,
      },
    },
    create,
    (id) => getComment(ctx, id),
  );
  return c.json(created, 201);
});

commentRoutes.patch("/comments/:id", async (c) => {
  const { body, expected } = await parseBody(c, commentUpdateSchema);
  return c.json(
    updateComment(c.get("ctx"), c.req.param("id"), {
      body,
      ...(expected !== undefined ? { expected } : {}),
    }),
  );
});

commentRoutes.delete("/comments/:id", (c) => {
  deleteComment(c.get("ctx"), c.req.param("id"));
  return c.body(null, 204);
});

commentRoutes.post("/comments/:id/restore", (c) => {
  return c.json(restoreComment(c.get("ctx"), c.req.param("id")));
});

commentRoutes.post("/comments/:id/dismiss", (c) => {
  requireSession(c);
  return c.json(dismissQuestion(c.get("ctx"), c.req.param("id")));
});

commentRoutes.post("/comments/:id/undismiss", (c) => {
  requireSession(c);
  return c.json(undoDismissQuestion(c.get("ctx"), c.req.param("id")));
});
