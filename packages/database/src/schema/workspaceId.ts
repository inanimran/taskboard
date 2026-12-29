import { text } from "drizzle-orm/pg-core";

/** The workspace a row belongs to; first in the table's primary key and in every reference. */
export const workspaceId = () => text("workspace_id").notNull();
