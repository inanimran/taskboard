import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Ctx } from "@taskboard/core";
import { registerBoardTools } from "./boards";
import { registerCommentTools } from "./comments";
import { registerLabelTools } from "./labels";
import { registerMiscTools } from "./misc";
import { registerPropertyTools } from "./properties";
import { registerStageTools } from "./stages";
import { registerTaskTools } from "./tasks";

export function registerTools(server: McpServer, ctx: Ctx): void {
  registerBoardTools(server, ctx);
  registerStageTools(server, ctx);
  registerLabelTools(server, ctx);
  registerPropertyTools(server, ctx);
  registerTaskTools(server, ctx);
  registerCommentTools(server, ctx);
  registerMiscTools(server, ctx);
}
