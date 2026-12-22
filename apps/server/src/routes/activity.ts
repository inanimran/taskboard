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

activityRoutes.get("/activity", (c) => {
  // Existing task/board history calls pass taskId (or offset) and keep the flat array shape.
  if (c.req.query("taskId") !== undefined || c.req.query("offset") !== undefined) {
    const query = parseQuery(c, activityQuerySchema);
    return c.json(listActivity(c.get("ctx"), query));
  }
  const query = parseQuery(c, activityFeedQuerySchema);
  return c.json(getActivityFeed(c.get("ctx"), query));
});

activityRoutes.get("/activity/unseen", (c) => {
  return c.json(activityUnseenCounts(c.get("ctx")));
});

activityRoutes.get("/calendar", (c) => {
  const { from, to } = parseQuery(c, calendarQuerySchema);
  return c.json(calendarTasks(c.get("ctx"), from, to));
});

activityRoutes.get("/home", (c) => {
  const { asOf } = parseQuery(c, homeQuerySchema);
  return c.json(homeTaskGroups(c.get("ctx"), asOf ? new Date(asOf) : undefined));
});
