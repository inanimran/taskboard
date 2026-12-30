import { sql } from "drizzle-orm";
import { check, primaryKey, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt } from "./columns";
import { workspaces } from "./workspaces";

/**
 * Every address a workspace has or once had. They stay its own for good, so an old link or a saved
 * setting never leads into the workspace of somebody else.
 */
export const workspaceAddresses = t(
  "workspace_addresses",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.slug] }),
    uniqueIndex("workspace_addresses_slug_unique").on(tbl.slug),
    check("workspace_addresses_slug_check", sql`${tbl.slug} = lower(${tbl.slug})`),
  ],
);
