import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  primaryKey,
  pgTable as t,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, softDelete } from "./columns";
import { files } from "./files";
import { taskComments } from "./taskComments";
import { tasks } from "./tasks";
import { users } from "./users";
import { workspaceId } from "./workspaceId";

export const FILE_PLACES = ["task", "notes", "comment"] as const;

/**
 * One use of a file: attached to a task, or linked in its notes or in a comment. A file stays as long
 * as it has any, also in the trash, so rows go only when the text drops the link or the trash is
 * emptied. Only an attachment has a place in the trash of its own.
 */
export const fileRefs = t(
  "file_refs",
  {
    workspaceId: workspaceId(),
    id: text("id").notNull(),
    /** Internal insertion order. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    fileId: text("file_id").notNull(),
    taskId: text("task_id").notNull(),
    commentId: text("comment_id"),
    place: text("place", { enum: FILE_PLACES }).notNull(),
    createdBy: text("created_by"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    createdAt: createdAt(),
    ...softDelete(),
  },
  (tbl) => [
    primaryKey({ columns: [tbl.workspaceId, tbl.id] }),
    // Without a cascade, so that a file in use can never be removed. The migration makes it wait for the
    // end of the transaction, which Drizzle cannot say: a workspace takes both tables with it, in any order.
    foreignKey({
      name: "file_refs_file_fk",
      columns: [tbl.workspaceId, tbl.fileId],
      foreignColumns: [files.workspaceId, files.id],
    }),
    foreignKey({
      name: "file_refs_task_fk",
      columns: [tbl.workspaceId, tbl.taskId],
      foreignColumns: [tasks.workspaceId, tasks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "file_refs_comment_fk",
      columns: [tbl.workspaceId, tbl.commentId],
      foreignColumns: [taskComments.workspaceId, taskComments.id],
    }).onDelete("cascade"),
    uniqueIndex("file_refs_task_unique")
      .on(tbl.workspaceId, tbl.taskId, tbl.fileId)
      .where(sql`${tbl.place} = 'task' and ${tbl.deletedAt} is null`),
    uniqueIndex("file_refs_notes_unique")
      .on(tbl.workspaceId, tbl.taskId, tbl.fileId)
      .where(sql`${tbl.place} = 'notes'`),
    uniqueIndex("file_refs_comment_unique")
      .on(tbl.workspaceId, tbl.commentId, tbl.fileId)
      .where(sql`${tbl.commentId} is not null`),
    index("file_refs_task_idx").on(tbl.workspaceId, tbl.taskId),
    index("file_refs_file_idx").on(tbl.workspaceId, tbl.fileId),
    index("file_refs_batch_idx")
      .on(tbl.workspaceId, tbl.deleteBatchId)
      .where(sql`${tbl.deleteBatchId} is not null`),
    check("file_refs_place_check", sql`${tbl.place} in ('task', 'notes', 'comment')`),
    check("file_refs_comment_check", sql`(${tbl.place} = 'comment') = (${tbl.commentId} is not null)`),
    check("file_refs_trash_check", sql`${tbl.place} = 'task' or ${tbl.deletedAt} is null`),
  ],
);
