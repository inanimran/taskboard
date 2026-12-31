import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { findFileLinks } from "../fileLinks";
import type { NewRow } from "../workspaceDb";
import { logActivity } from "./activity";
import { lockTask, lockTasks } from "./locks";
import type { TaskRow } from "./shared";
import { batchIdOf, type RestoreResult, restoreBatch, softDelete } from "./trash";
import { chunks, insertMany } from "./util";

/**
 * Files on tasks and in texts. Everything that uses a file has a row in `file_refs`, written in the
 * same transaction as the text or the attachment, and only a file without one is ever removed; see
 * `fileStore.ts` for storing and removing the contents.
 */

const F = schema.files;
const R = schema.fileRefs;

export type FileRow = typeof F.$inferSelect;

/** A file as the API shows it. */
export type TaskFile = {
  id: string;
  name: string;
  contentType: string;
  /** In bytes. */
  size: number;
  /** Of an image with a preview, the right way up; null for everything else. */
  width: number | null;
  height: number | null;
  /** Whether there is a small image to show; without one it is shown as a card with its name. */
  hasPreview: boolean;
  createdBy: string | null;
  createdByUserId: string | null;
  createdAt: string;
};

/** A file attached to a task. The same file can be attached to several, each with an id of its own. */
export type TaskAttachment = {
  id: string;
  taskId: string;
  file: TaskFile;
  createdBy: string | null;
  createdByUserId: string | null;
  createdAt: string;
};

export function toTaskFile(row: FileRow): TaskFile {
  const { id, name, contentType, size, width, height, createdBy, createdByUserId, createdAt } = row;
  const hasPreview = row.previewSize !== null;
  return { id, name, contentType, size, width, height, hasPreview, createdBy, createdByUserId, createdAt };
}

function toAttachment(ref: typeof R.$inferSelect, file: FileRow): TaskAttachment {
  const { id, taskId, createdBy, createdByUserId, createdAt } = ref;
  return { id, taskId, file: toTaskFile(file), createdBy, createdByUserId, createdAt };
}

/** The files of a task: those attached to it, and those its notes link to. */
export type TaskFiles = { attachments: TaskAttachment[]; files: TaskFile[] };

export async function loadTaskFiles(ctx: Ctx, taskIds: string[]): Promise<Map<string, TaskFiles>> {
  const out = new Map<string, TaskFiles>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    if (!chunk.length) continue;
    const rows = await ctx.ws
      .select({ ref: R, file: F })
      .from(R)
      .innerJoin(F, eq(F.id, R.fileId))
      .where(and(inArray(R.taskId, chunk), isNull(R.commentId), isNull(R.deletedAt), eq(F.status, "ready")))
      .orderBy(asc(R.seq));
    for (const { ref, file } of rows) {
      const found = out.get(ref.taskId) ?? { attachments: [], files: [] };
      if (ref.place === "task") found.attachments.push(toAttachment(ref, file));
      else found.files.push(toTaskFile(file));
      out.set(ref.taskId, found);
    }
  }
  return out;
}

/** The files each of these comments links to. */
export async function loadCommentFiles(ctx: Ctx, commentIds: string[]): Promise<Map<string, TaskFile[]>> {
  const out = new Map<string, TaskFile[]>();
  for (const chunk of chunks([...new Set(commentIds)])) {
    if (!chunk.length) continue;
    const rows = await ctx.ws
      .select({ commentId: R.commentId, file: F })
      .from(R)
      .innerJoin(F, eq(F.id, R.fileId))
      .where(and(inArray(R.commentId, chunk), isNotNull(R.commentId), eq(F.status, "ready")))
      .orderBy(asc(R.seq));
    for (const { commentId, file } of rows) {
      const id = commentId as string;
      out.set(id, [...(out.get(id) ?? []), toTaskFile(file)]);
    }
  }
  return out;
}

/**
 * Finds the files among `ids` that can be used, and holds on to them until a reference is written.
 * Whoever adds a reference goes through here, and whoever lets a file go locks it as well and only then
 * looks for references, so one of the two always sees the other. A file that is still arriving counts:
 * a text may name it already, and when the upload fails its references go with it.
 */
async function takeFiles(ctx: Ctx, ids: string[]): Promise<Map<string, FileRow>> {
  const out = new Map<string, FileRow>();
  for (const chunk of chunks([...new Set(ids)].sort())) {
    if (!chunk.length) continue;
    const rows = await ctx.ws
      .select()
      .from(F)
      .where(and(inArray(F.id, chunk), ne(F.status, "deleting")))
      .orderBy(sql`${F.id} collate "C" asc`)
      .for("no key update");
    for (const row of rows) out.set(row.id, row);
  }
  const waiting = [...out.values()]
    .filter((row) => row.status === "ready" && row.deleteAfter !== null)
    .map((row) => row.id);
  for (const chunk of chunks(waiting)) {
    await ctx.ws.update(F).set({ deleteAfter: null }).where(inArray(F.id, chunk));
  }
  return out;
}

const newRef = (ctx: Ctx, ref: Pick<NewRow<typeof R>, "fileId" | "taskId" | "place" | "commentId">) => ({
  id: randomUUID(),
  ...ref,
  createdBy: ctx.actor,
  createdByUserId: ctx.userId,
  createdAt: ctx.now().toISOString(),
});

/**
 * Brings the references in step with one saved text: a task's notes, or a comment. The caller has
 * locked the task. Links to files that are not in this workspace stay plain links.
 */
export async function syncFileRefs(
  ctx: Ctx,
  taskId: string,
  commentId: string | null,
  text: string | null,
): Promise<void> {
  const place = commentId === null ? "notes" : "comment";
  const linked = new Set(findFileLinks(text ?? ""));
  const existing = await ctx.ws
    .select({ id: R.id, fileId: R.fileId })
    .from(R)
    .where(and(eq(R.taskId, taskId), eq(R.place, place), ...(commentId ? [eq(R.commentId, commentId)] : [])));
  const dropped = existing.filter((ref) => !linked.has(ref.fileId)).map((ref) => ref.id);
  for (const chunk of chunks(dropped)) await ctx.ws.delete(R).where(inArray(R.id, chunk));
  for (const { fileId } of existing) linked.delete(fileId);
  const files = await takeFiles(ctx, [...linked]);
  const added = [...linked].filter((id) => files.has(id));
  await insertMany(
    ctx,
    R,
    added.map((fileId) => newRef(ctx, { fileId, taskId, commentId, place })),
  );
}

/** Gives copies of tasks what the originals use, without copying any contents. */
export async function copyTaskFiles(ctx: Ctx, copyOf: ReadonlyMap<string, string>): Promise<void> {
  for (const chunk of chunks([...copyOf.keys()])) {
    const refs = await ctx.ws
      .select()
      .from(R)
      .where(and(inArray(R.taskId, chunk), isNull(R.commentId), isNull(R.deletedAt)))
      .orderBy(asc(R.seq));
    const files = await takeFiles(
      ctx,
      refs.map((ref) => ref.fileId),
    );
    const copies = refs.flatMap(({ fileId, taskId, place }) => {
      const copy = copyOf.get(taskId);
      return copy && files.has(fileId) ? [newRef(ctx, { fileId, taskId: copy, commentId: null, place })] : [];
    });
    await insertMany(ctx, R, copies);
  }
}

const liveAttachment = and(eq(R.place, "task"), isNull(R.deletedAt));

const aboutAttachment = (ref: { id: string }, file: Pick<FileRow, "id" | "name" | "size">) => ({
  attachmentId: ref.id,
  fileId: file.id,
  name: file.name,
  size: file.size,
});

/** Attaches a file to a task that the caller has locked; one that is attached already stays as it is. */
export async function attachInTx(
  ctx: Ctx,
  task: Pick<TaskRow, "id" | "boardId">,
  fileId: string,
): Promise<TaskAttachment> {
  const file = (await takeFiles(ctx, [fileId])).get(fileId);
  if (file?.status !== "ready") throw new ServiceError("not_found", "File not found");
  const here = and(eq(R.taskId, task.id), eq(R.fileId, fileId), liveAttachment);
  const [existing] = await ctx.ws.select().from(R).where(here).limit(1);
  if (existing) return toAttachment(existing, file);
  await ctx.ws.insert(R).values(newRef(ctx, { fileId, taskId: task.id, commentId: null, place: "task" }));
  const [ref] = await ctx.ws.select().from(R).where(here).limit(1);
  if (!ref) throw new Error("The new attachment is not there");
  emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
  await logActivity(ctx, {
    taskId: task.id,
    boardId: task.boardId,
    action: "task.attachment_added",
    details: aboutAttachment(ref, file),
  });
  return toAttachment(ref, file);
}

/** Tells pages that show a text about a file in it that has just arrived. True when there is any. */
export async function announceFile(ctx: Ctx, fileId: string): Promise<boolean> {
  const T = schema.tasks;
  const uses = await ctx.ws
    .select({ taskId: R.taskId, commentId: R.commentId, boardId: T.boardId })
    .from(R)
    .innerJoin(T, eq(T.id, R.taskId))
    .where(eq(R.fileId, fileId));
  for (const { taskId, commentId, boardId } of uses) {
    const entity = commentId === null ? "task" : "comment";
    emitChange(ctx, { entity, id: commentId ?? taskId, boardId, action: "updated" });
  }
  return uses.length > 0;
}

/** Attaches a file that is here already, such as one from another task. */
export async function attachFile(ctx: Ctx, taskId: string, fileId: string): Promise<TaskAttachment> {
  return await tx(
    ctx,
    async (ctx) => await attachInTx(ctx, await lockTask(ctx, taskId), fileId.toLowerCase()),
  );
}

/** The attachment a finished upload made, if it is still there. */
export async function attachmentOf(ctx: Ctx, fileId: string, taskId: string): Promise<TaskAttachment | null> {
  const [row] = await ctx.ws
    .select({ ref: R, file: F })
    .from(R)
    .innerJoin(F, eq(F.id, R.fileId))
    .where(and(eq(R.fileId, fileId), eq(R.taskId, taskId), liveAttachment))
    .limit(1);
  return row ? toAttachment(row.ref, row.file) : null;
}

/** Moves an attachment to the trash; `restoreAttachment` brings it back. Texts that link to the file keep it. */
export async function removeAttachment(ctx: Ctx, id: string): Promise<void> {
  await tx(ctx, async (ctx) => {
    const read = async () => {
      const [row] = await ctx.ws
        .select({ ref: R, file: F })
        .from(R)
        .innerJoin(F, eq(F.id, R.fileId))
        .where(and(eq(R.id, id), liveAttachment))
        .limit(1);
      if (!row) throw new ServiceError("not_found", "Attachment not found");
      return row;
    };
    const task = await lockTasks(ctx, [(await read()).ref.taskId]);
    const { ref, file } = await read();
    await softDelete(ctx, "attachment", id);
    await logActivity(ctx, {
      taskId: ref.taskId,
      boardId: task.get(ref.taskId)?.boardId ?? null,
      action: "task.attachment_removed",
      details: aboutAttachment(ref, file),
    });
  });
}

export async function restoreAttachment(ctx: Ctx, id: string): Promise<RestoreResult> {
  return await restoreBatch(ctx, batchIdOf("attachment", id));
}
