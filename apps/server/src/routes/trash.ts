import { listTrash, restoreBatch, trashQuerySchema } from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseQuery } from "../http";

export const trashRoutes = new Hono<AppEnv>();

trashRoutes.get("/trash", async (c) => {
  const query = parseQuery(c, trashQuerySchema);
  return c.json(await listTrash(c.get("ctx"), query));
});

trashRoutes.post("/trash/:batchId/restore", async (c) => {
  return c.json(await restoreBatch(c.get("ctx"), c.req.param("batchId")));
});
