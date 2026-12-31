import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Ctx, FileStore } from "@taskboard/core";
import { log } from "../../log";
import { registerBoardTools } from "./boards";
import { registerCommentTools } from "./comments";
import { registerFileTools } from "./files";
import { registerLabelTools } from "./labels";
import { registerMiscTools } from "./misc";
import { registerPropertyTools } from "./properties";
import { registerStageTools } from "./stages";
import { registerTaskTools } from "./tasks";
import { registerUserTools } from "./users";

export function registerTools(server: McpServer, ctx: Ctx, files: FileStore): void {
  const protocol = server.server;
  const setRequestHandler = protocol.setRequestHandler.bind(protocol) as (
    schema: unknown,
    handler: (...args: unknown[]) => unknown,
  ) => void;
  protocol.setRequestHandler = ((schema: unknown, handler: (...args: unknown[]) => unknown) => {
    if (schema !== CallToolRequestSchema) return setRequestHandler(schema, handler);
    return setRequestHandler(schema, async (request: unknown, extra: unknown) => {
      const start = performance.now();
      let ok = true;
      try {
        const result = await handler(request, extra);
        if (result && typeof result === "object" && "isError" in result && result.isError) ok = false;
        return result;
      } catch (err) {
        ok = false;
        throw err;
      } finally {
        // The name comes from the client and may be anything.
        const name = (request as { params: { name: string } }).params.name.slice(0, 100);
        log.info(
          { component: "mcp", tool: name, ok, ms: Math.round(performance.now() - start) },
          "tool call",
        );
      }
    });
  }) as typeof protocol.setRequestHandler;
  registerBoardTools(server, ctx);
  registerStageTools(server, ctx);
  registerLabelTools(server, ctx);
  registerPropertyTools(server, ctx);
  registerTaskTools(server, ctx);
  registerCommentTools(server, ctx);
  registerFileTools(server, ctx, files);
  registerUserTools(server, ctx);
  registerMiscTools(server, ctx);
}
