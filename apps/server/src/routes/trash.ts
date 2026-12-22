import { listTrash, restoreBatch, trashQuerySchema } from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseQuery } from "../http";

export const trashRoutes = new Hono<AppEnv>();

trashRoutes.get("/trash", (c) => {
  const query = parseQuery(c, trashQuerySchema);
  return c.json(listTrash(c.get("ctx"), query));
});

trashRoutes.post("/trash/:batchId/restore", (c) => {
  return c.json(restoreBatch(c.get("ctx"), c.req.param("batchId")));
});
