import {
  archiveBoard,
  boardCards,
  boardCardsQuerySchema,
  boardCreateSchema,
  boardListQuerySchema,
  boardReorderSchema,
  boardStarSchema,
  boardUpdateSchema,
  createBoard,
  deleteBoard,
  listBoards,
  listProperties,
  reorderBoards,
  requireBoard,
  restoreBoard,
  setDefaultBoard,
  starBoard,
  updateBoard,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseQuery } from "../http";

export const boardRoutes = new Hono<AppEnv>();

boardRoutes.get("/boards", (c) => {
  const { includeArchived } = parseQuery(c, boardListQuerySchema);
  return c.json(listBoards(c.get("ctx"), { includeArchived }));
});

boardRoutes.post("/boards", async (c) => {
  const input = await parseBody(c, boardCreateSchema);
  return c.json(createBoard(c.get("ctx"), input), 201);
});

boardRoutes.post("/boards/reorder", async (c) => {
  const { ids } = await parseBody(c, boardReorderSchema);
  reorderBoards(c.get("ctx"), ids);
  return c.body(null, 204);
});

boardRoutes.get("/boards/:id", (c) => {
  const board = requireBoard(c.get("ctx"), c.req.param("id"));
  return c.json({ ...board, properties: listProperties(c.get("ctx"), board.id) });
});

boardRoutes.patch("/boards/:id", async (c) => {
  const patch = await parseBody(c, boardUpdateSchema);
  return c.json(updateBoard(c.get("ctx"), c.req.param("id"), patch));
});

boardRoutes.delete("/boards/:id", (c) => {
  deleteBoard(c.get("ctx"), c.req.param("id"));
  return c.body(null, 204);
});

boardRoutes.post("/boards/:id/restore", (c) => {
  return c.json(restoreBoard(c.get("ctx"), c.req.param("id")));
});

boardRoutes.post("/boards/:id/archive", (c) => {
  return c.json(archiveBoard(c.get("ctx"), c.req.param("id"), true));
});

boardRoutes.post("/boards/:id/unarchive", (c) => {
  return c.json(archiveBoard(c.get("ctx"), c.req.param("id"), false));
});

boardRoutes.post("/boards/:id/default", (c) => {
  return c.json(setDefaultBoard(c.get("ctx"), c.req.param("id")));
});

boardRoutes.post("/boards/:id/star", async (c) => {
  const { starred } = await parseBody(c, boardStarSchema);
  return c.json(starBoard(c.get("ctx"), c.req.param("id"), starred));
});

boardRoutes.get("/boards/:id/cards", (c) => {
  const query = parseQuery(c, boardCardsQuerySchema, { lists: ["labelId"] });
  return c.json(boardCards(c.get("ctx"), c.req.param("id"), query));
});
