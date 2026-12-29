import {
  activityFeedQuerySchema,
  activityQuerySchema,
  activityUnseenCounts,
  calendarQuerySchema,
  calendarTasks,
  getActivityFeed,
  homeQuerySchema,
  homeTaskGroups,
  listActivity,
} from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseQuery } from "../http";

export const activityRoutes = new Hono<AppEnv>();

activityRoutes.get("/activity", async (c) => {
  // Existing task/board history calls pass taskId (or offset) and keep the flat array shape.
  if (c.req.query("taskId") !== undefined || c.req.query("offset") !== undefined) {
    const query = parseQuery(c, activityQuerySchema);
    return c.json(await listActivity(c.get("ctx"), query));
  }
  const query = parseQuery(c, activityFeedQuerySchema);
  return c.json(await getActivityFeed(c.get("ctx"), query));
});

activityRoutes.get("/activity/unseen", async (c) => {
  return c.json(await activityUnseenCounts(c.get("ctx")));
});

activityRoutes.get("/calendar", async (c) => {
  const { from, to, assigneeId } = parseQuery(c, calendarQuerySchema, {
    lists: ["assigneeId"],
    nonEmpty: ["assigneeId"],
  });
  return c.json(await calendarTasks(c.get("ctx"), from, to, { assigneeId }));
});

activityRoutes.get("/home", async (c) => {
  const { asOf } = parseQuery(c, homeQuerySchema);
  return c.json(await homeTaskGroups(c.get("ctx"), asOf ? new Date(asOf) : undefined));
});
