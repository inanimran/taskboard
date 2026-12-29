import { text } from "drizzle-orm/pg-core";

/**
 * TEMPORARY BRIDGE until services name their workspace themselves; must not reach a release.
 *
 * There is one workspace with this fixed id, and `workspace_id` falls back to it, so code that does
 * not know about workspaces yet keeps working. To remove it: delete `ONLY_WORKSPACE_ID`, drop
 * `.default(...)` below, fix what no longer compiles and generate a migration.
 */
export const ONLY_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

/** The workspace a row belongs to; first in the table's primary key and in every reference. */
export const workspaceId = () => text("workspace_id").notNull().default(ONLY_WORKSPACE_ID);
