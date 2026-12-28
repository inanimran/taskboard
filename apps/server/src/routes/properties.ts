import {
  createProperty,
  deleteProperty,
  listProperties,
  propertyCreateSchema,
  propertyReorderSchema,
  propertyUpdateSchema,
  reorderProperties,
  updateProperty,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody } from "../http";

export const propertyRoutes = new Hono<AppEnv>();

propertyRoutes.get("/boards/:id/properties", async (c) => {
  return c.json(await listProperties(c.get("ctx"), c.req.param("id")));
});

propertyRoutes.post("/boards/:id/properties", async (c) => {
  const input = await parseBody(c, propertyCreateSchema);
  return c.json(await createProperty(c.get("ctx"), c.req.param("id"), input), 201);
});

propertyRoutes.post("/boards/:id/properties/reorder", async (c) => {
  const { ids } = await parseBody(c, propertyReorderSchema);
  return c.json(await reorderProperties(c.get("ctx"), c.req.param("id"), ids));
});

propertyRoutes.patch("/properties/:id", async (c) => {
  const patch = await parseBody(c, propertyUpdateSchema);
  return c.json(await updateProperty(c.get("ctx"), c.req.param("id"), patch));
});

propertyRoutes.delete("/properties/:id", async (c) => {
  await deleteProperty(c.get("ctx"), c.req.param("id"));
  return c.body(null, 204);
});
