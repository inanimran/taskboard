import { agentSeenSchema, getAgentChanges, markAgentChangesSeen } from "@taskboard/core";
import { Hono } from "hono";
import { type AppEnv, parseBody, requireSession } from "../http";

export const agentChangeRoutes = new Hono<AppEnv>();

agentChangeRoutes.get("/agent-changes", (c) => {
  return c.json(getAgentChanges(c.get("ctx")));
});

agentChangeRoutes.post("/agent-changes/seen", async (c) => {
  requireSession(c);
  const input = await parseBody(c, agentSeenSchema);
  return c.json(markAgentChangesSeen(c.get("ctx"), input));
});
