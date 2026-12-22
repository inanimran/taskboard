import {
  commentCreateSchema,
  commentUpdateSchema,
  countComments,
  createComment,
  deleteComment,
  dismissQuestion,
  listComments,
  paginationSchema,
  restoreComment,
  undoDismissQuestion,
  updateComment,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseQuery, requireSession } from "../http";

export const commentRoutes = new Hono<AppEnv>();

commentRoutes.get("/tasks/:idOrKey/comments", (c) => {
  const page = parseQuery(c, paginationSchema);
  const idOrKey = c.req.param("idOrKey");
  const comments = listComments(c.get("ctx"), idOrKey, page);
  const total = countComments(c.get("ctx"), idOrKey);
  return c.json({ comments, total });
});

commentRoutes.post("/tasks/:idOrKey/comments", async (c) => {
  const { body, needsAnswer } = await parseBody(c, commentCreateSchema);
  return c.json(createComment(c.get("ctx"), c.req.param("idOrKey"), body, { needsAnswer }), 201);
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
