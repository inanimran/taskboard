import {
  createLabel,
  deleteLabel,
  labelCreateSchema,
  labelUpdateSchema,
  listLabels,
  updateLabel,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody } from "../http";

export const labelRoutes = new Hono<AppEnv>();

labelRoutes.get("/boards/:id/labels", (c) => {
  return c.json(listLabels(c.get("ctx"), c.req.param("id")));
});

labelRoutes.post("/boards/:id/labels", async (c) => {
  const input = await parseBody(c, labelCreateSchema);
  return c.json(createLabel(c.get("ctx"), c.req.param("id"), input), 201);
});

labelRoutes.patch("/labels/:id", async (c) => {
  const patch = await parseBody(c, labelUpdateSchema);
  return c.json(updateLabel(c.get("ctx"), c.req.param("id"), patch));
});

labelRoutes.delete("/labels/:id", (c) => {
  deleteLabel(c.get("ctx"), c.req.param("id"));
  return c.body(null, 204);
});
