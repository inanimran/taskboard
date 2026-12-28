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
  snapshot,
  undoDismissQuestion,
  updateComment,
  withIdempotency,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseIdempotencyKey, parseQuery, requireSession } from "../http";

export const commentRoutes = new Hono<AppEnv>();

commentRoutes.get("/tasks/:idOrKey/comments", async (c) => {
  const page = parseQuery(c, paginationSchema);
  const idOrKey = c.req.param("idOrKey");
  const ctx = c.get("ctx");
  const { comments, total } = await snapshot(ctx, async (ctx) => ({
    comments: await listComments(ctx, idOrKey, page),
    total: await countComments(ctx, idOrKey),
  }));
  return c.json({ comments, total });
});

commentRoutes.post("/tasks/:idOrKey/comments", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, commentCreateSchema);
  const { body, needsAnswer, suggestedAnswers } = input;
  const ctx = c.get("ctx");
  const taskRef = c.req.param("idOrKey");
  if (idempotencyKey === undefined) {
    return c.json(await createComment(ctx, taskRef, body, { needsAnswer, suggestedAnswers }), 201);
  }
  const created = await withIdempotency(
    ctx,
    {
      key: idempotencyKey,
      kind: "comment",
      request: {
        taskId: await resolveTaskId(ctx, taskRef, { includeTrashed: true }),
        body,
        needsAnswer: Boolean(needsAnswer),
        suggestedAnswers: suggestedAnswers ?? null,
      },
    },
    (ctx) => createComment(ctx, taskRef, body, { needsAnswer, suggestedAnswers }),
    (ctx, id) => getComment(ctx, id),
  );
  return c.json(created, 201);
});

commentRoutes.patch("/comments/:id", async (c) => {
  const { body, expected } = await parseBody(c, commentUpdateSchema);
  return c.json(
    await updateComment(c.get("ctx"), c.req.param("id"), {
      body,
      ...(expected !== undefined ? { expected } : {}),
    }),
  );
});

commentRoutes.delete("/comments/:id", async (c) => {
  await deleteComment(c.get("ctx"), c.req.param("id"));
  return c.body(null, 204);
});

commentRoutes.post("/comments/:id/restore", async (c) => {
  return c.json(await restoreComment(c.get("ctx"), c.req.param("id")));
});

commentRoutes.post("/comments/:id/dismiss", async (c) => {
  requireSession(c);
  return c.json(await dismissQuestion(c.get("ctx"), c.req.param("id")));
});

commentRoutes.post("/comments/:id/undismiss", async (c) => {
  requireSession(c);
  return c.json(await undoDismissQuestion(c.get("ctx"), c.req.param("id")));
});
