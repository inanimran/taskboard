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

boardRoutes.get("/boards", async (c) => {
  const { includeArchived } = parseQuery(c, boardListQuerySchema);
  return c.json(await listBoards(c.get("ctx"), { includeArchived }));
});

boardRoutes.post("/boards", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, boardCreateSchema);
  const ctx = c.get("ctx");
  if (idempotencyKey === undefined) return c.json(await createBoard(ctx, input), 201);
  const request = {
    name: input.name?.trim() || "Untitled board",
    description: input.description?.trim() || null,
    key: input.key !== undefined ? input.key.trim().toUpperCase() : null,
    // Not the default stages from the settings: those may change before a retry, which must still match.
    stages: input.stages?.length
      ? input.stages.map((stage) => stage.trim() || "Backlog")
      : [...DEFAULT_STAGE_NAMES],
  };
  const created = await withIdempotency(
    ctx,
    { key: idempotencyKey, kind: "board", request },
    (ctx) => createBoard(ctx, input),
    async (ctx, id) => {
      const board = await getBoard(ctx, id);
      return board ? { ...board, stages: await listStages(ctx, id) } : null;
    },
  );
  return c.json(created, 201);
});

boardRoutes.post("/boards/reorder", async (c) => {
  const { ids } = await parseBody(c, boardReorderSchema);
  await reorderBoards(c.get("ctx"), ids);
  return c.body(null, 204);
});

boardRoutes.get("/boards/:id", async (c) => {
  const ctx = c.get("ctx");
  const board = await requireBoard(ctx, c.req.param("id"));
  return c.json({ ...board, properties: await listProperties(ctx, board.id) });
});

boardRoutes.patch("/boards/:id", async (c) => {
  const patch = await parseBody(c, boardUpdateSchema);
  return c.json(await updateBoard(c.get("ctx"), c.req.param("id"), patch));
});

boardRoutes.delete("/boards/:id", async (c) => {
  await deleteBoard(c.get("ctx"), c.req.param("id"));
  return c.body(null, 204);
});

boardRoutes.post("/boards/:id/restore", async (c) => {
  return c.json(await restoreBoard(c.get("ctx"), c.req.param("id")));
});

boardRoutes.post("/boards/:id/archive", async (c) => {
  return c.json(await archiveBoard(c.get("ctx"), c.req.param("id"), true));
});

boardRoutes.post("/boards/:id/unarchive", async (c) => {
  return c.json(await archiveBoard(c.get("ctx"), c.req.param("id"), false));
});

boardRoutes.post("/boards/:id/default", async (c) => {
  return c.json(await setDefaultBoard(c.get("ctx"), c.req.param("id")));
});

boardRoutes.post("/boards/:id/star", async (c) => {
  const { starred } = await parseBody(c, boardStarSchema);
  return c.json(await starBoard(c.get("ctx"), c.req.param("id"), starred));
});

boardRoutes.get("/boards/:id/cards", async (c) => {
  const query = parseQuery(c, boardCardsQuerySchema, {
    lists: ["labelId", "assigneeId"],
    nonEmpty: ["assigneeId"],
  });
  return c.json(await boardCards(c.get("ctx"), c.req.param("id"), query));
});
