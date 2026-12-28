import {
  createStage,
  deleteStage,
  listStages,
  reorderStages,
  restoreStage,
  stageCreateSchema,
  stageDeleteSchema,
  stageReorderSchema,
  stageUpdateSchema,
  updateStage,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody } from "../http";

export const stageRoutes = new Hono<AppEnv>();

stageRoutes.get("/boards/:id/stages", async (c) => {
  return c.json(await listStages(c.get("ctx"), c.req.param("id")));
});

stageRoutes.post("/boards/:id/stages", async (c) => {
  const input = await parseBody(c, stageCreateSchema);
  return c.json(await createStage(c.get("ctx"), c.req.param("id"), input), 201);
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
