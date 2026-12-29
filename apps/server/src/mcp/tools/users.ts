import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { accountsDb, type Ctx, ServiceError } from "@taskboard/core";
import { listUsers } from "@taskboard/platform";
import { z } from "zod";
import { runTool } from "./shared";

export function registerUserTools(server: McpServer, ctx: Ctx): void {
  server.registerTool(
    "list_users",
    {
      title: "List users",
      description:
        'List people who can be assigned tasks, with their usernames and ids, and who owns your API key. Use a username or id as assignee, or "me" for the key owner. Pass include_disabled=true to include turned-off people.',
      inputSchema: z
        .object({
          include_disabled: z
            .boolean()
            .optional()
            .describe("Include turned-off accounts too (default false)."),
        })
        .strict(),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool(async () => {
        if (!ctx.userId) throw new ServiceError("forbidden", "An account is needed for this key");
        const all = (await listUsers(accountsDb(ctx))).sort((a, b) => a.username.localeCompare(b.username));
        const owner = all.find((user) => user.id === ctx.userId);
        if (!owner) throw new ServiceError("not_found", "Owner account not found");
        return {
          owner: { id: owner.id, username: owner.username },
          users: all
            .filter((user) => args.include_disabled === true || user.disabledAt === null)
            .map((user) => ({
              id: user.id,
              username: user.username,
              disabled: user.disabledAt !== null,
            })),
        };
      }),
  );
}
