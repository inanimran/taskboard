import { sql } from "drizzle-orm";
import { check, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, json, timestamp, updatedAt } from "./columns";

/** One company, team or person. Boards and everything on them belong to exactly one workspace. */
export const workspaces = t(
  "workspaces",
  {
    id: text("id").primaryKey(),
    /** Short lowercase name for addresses; unique on the server. */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** Zone for all-day reminders and repeating tasks; null follows the server's TZ, else UTC. */
    timezone: text("timezone"),
    /** Stages new boards start with, in order; null means the built-in ones. */
    defaultStages: json<{ name: string; color: string | null }[]>("default_stages"),
    archivedAt: timestamp("archived_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (tbl) => [
    uniqueIndex("workspaces_slug_unique").on(sql`lower(${tbl.slug})`),
    check("workspaces_slug_check", sql`${tbl.slug} ~ '^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$'`),
  ],
);
