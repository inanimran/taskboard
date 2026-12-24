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
  DEFAULT_STAGE_NAMES,
  deleteBoard,
  getBoard,
  listBoards,
  listProperties,
  listStages,
  reorderBoards,
  requireBoard,
  restoreBoard,
  setDefaultBoard,
  starBoard,
  updateBoard,
  withIdempotency,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseIdempotencyKey, parseQuery } from "../http";

export const boardRoutes = new Hono<AppEnv>();

boardRoutes.get("/boards", (c) => {
  const { includeArchived } = parseQuery(c, boardListQuerySchema);
  return c.json(listBoards(c.get("ctx"), { includeArchived }));
});

boardRoutes.post("/boards", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, boardCreateSchema);
  const ctx = c.get("ctx");
  const create = () => createBoard(ctx, input);
  if (idempotencyKey === undefined) return c.json(create(), 201);
  const request = {
    name: input.name?.trim() || "Untitled board",
    description: input.description?.trim() || null,
    key: input.key !== undefined ? input.key.trim().toUpperCase() : null,
    // Not the default stages from the settings: those may change before a retry, which must still match.
    stages: input.stages?.length
      ? input.stages.map((stage) => stage.trim() || "Backlog")
      : [...DEFAULT_STAGE_NAMES],
  };
  const created = withIdempotency(ctx, { key: idempotencyKey, kind: "board", request }, create, (id) => {
    const board = getBoard(ctx, id);
    return board ? { ...board, stages: listStages(ctx, id) } : null;
  });
  return c.json(created, 201);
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
