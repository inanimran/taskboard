import {
  createStage,
  deleteStage,
  getStage,
  listStages,
  reorderStages,
  resolveBoardId,
  restoreStage,
  stageCreateSchema,
  stageDeleteSchema,
  stageReorderSchema,
  stageUpdateSchema,
  updateStage,
  withIdempotency,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, parseIdempotencyKey } from "../http";

export const stageRoutes = new Hono<AppEnv>();

stageRoutes.get("/boards/:id/stages", async (c) => {
  return c.json(await listStages(c.get("ctx"), c.req.param("id")));
});

stageRoutes.post("/boards/:id/stages", async (c) => {
  const idempotencyKey = parseIdempotencyKey(c);
  const input = await parseBody(c, stageCreateSchema);
  const ctx = c.get("ctx");
  const boardRef = c.req.param("id");
  if (idempotencyKey === undefined) return c.json(await createStage(ctx, boardRef, input), 201);
  const boardId = (await resolveBoardId(ctx, boardRef)) ?? boardRef;
  const request = {
    boardId,
    name: input.name.trim() || "Untitled stage",
    color: input.color?.trim() || null,
    position: input.position ?? null,
  };
  const created = await withIdempotency(
    ctx,
    { key: idempotencyKey, kind: "stage", request },
    (ctx) => createStage(ctx, boardId, input),
    (ctx, id) => getStage(ctx, id),
  );
  return c.json(created, 201);
});

stageRoutes.post("/boards/:id/stages/reorder", async (c) => {
  const { ids } = await parseBody(c, stageReorderSchema);
  return c.json(await reorderStages(c.get("ctx"), c.req.param("id"), ids));
});

stageRoutes.patch("/stages/:id", async (c) => {
  const patch = await parseBody(c, stageUpdateSchema);
  return c.json(await updateStage(c.get("ctx"), c.req.param("id"), patch));
});

stageRoutes.delete("/stages/:id", async (c) => {
  const opts = await parseBody(c, stageDeleteSchema);
  return c.json(await deleteStage(c.get("ctx"), c.req.param("id"), opts));
});

stageRoutes.post("/stages/:id/restore", async (c) => {
  return c.json(await restoreStage(c.get("ctx"), c.req.param("id")));
});
