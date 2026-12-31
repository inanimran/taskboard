import { sql } from "drizzle-orm";
import { bigint, check, index, integer, primaryKey, pgTable as t, text } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./columns";
import { users } from "./users";
import { workspaceId } from "./workspaceId";
import { workspaces } from "./workspaces";

export const FILE_STATUSES = ["pending", "ready", "deleting"] as const;

/**
 * What is known about a stored file; its contents are in a folder or a bucket, under a name made from
 * the workspace and the id. What uses the file is in `file_refs`.
 */
export const files = t(
  "files",
  {
    workspaceId: workspaceId().references(() => workspaces.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    /** `pending` until all of it is stored. `deleting` once it is on its way out, and nothing may use it. */
    status: text("status", { enum: FILE_STATUSES }).notNull().default("pending"),
    /** Where the contents are; the settings may name another place for new files by now. */
    storage: text("storage").notNull(),
    name: text("name").notNull(),
    contentType: text("content_type").notNull().default("application/octet-stream"),
    /** In bytes. While `pending`, what the upload says it will be, or 0. */
    size: bigint("size", { mode: "number" }).notNull(),
    sha256: text("sha256"),
    /** Of an image with a preview, the right way up. */
    width: integer("width"),
    height: integer("height"),
    /** Bytes of the preview; null when there is none. */
    previewSize: integer("preview_size"),
    /** From then on it goes if nothing uses it. Null while something is known to. */
    deleteAfter: timestamp("delete_after"),
    createdBy: text("created_by"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    createdAt: createdAt(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    index("files_delete_after_idx")
      .on(tbl.workspaceId, tbl.deleteAfter)
      .where(sql`${tbl.deleteAfter} is not null`),
    check("files_status_check", sql`${tbl.status} in ('pending', 'ready', 'deleting')`),
    check("files_storage_check", sql`${tbl.storage} in ('local', 's3')`),
    check("files_size_check", sql`${tbl.size} >= 0`),
  ],
);
