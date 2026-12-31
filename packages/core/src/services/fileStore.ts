import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { idempotencyConflict } from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { asServer, type Ctx, tx } from "../ctx";
import { contentTypeOf, HEAD_BYTES, isSafeImage } from "../files/contentType";
import { cleanFileName } from "../files/fileName";
import { type Download, type FileStorage, previewKeyOf, type Storages, storageKeyOf } from "../storage";
import {
  announceFile,
  attachInTx,
  attachmentOf,
  type FileRow,
  type TaskAttachment,
  type TaskFile,
  toTaskFile,
} from "./files";
import { idempotencyHash } from "./idempotency";
import { lockFileStorage, lockIdempotencyKey, lockTask } from "./locks";
import { requireTaskRow } from "./taskRows";

const F = schema.files;
const R = schema.fileRefs;
const K = schema.idempotencyKeys;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How long an upload may leave no trace of life after a crash before its row goes. */
const PENDING_MS = 2 * HOUR_MS;
/**
 * The text that links to it may still be a draft, which the browser keeps for a week after each change,
 * so this leaves time for one that is written over weeks.
 */
const NEVER_USED_MS = 30 * DAY_MS;
/** Time to bring back a text that linked to it; also makes a backup of files after the database whole. */
const NO_LONGER_USED_MS = 7 * DAY_MS;
/** Uploads of one person or key that run side by side. */
const MAX_AT_ONCE = 4;

/** A small image for a large one, and the size of the large one, the right way up. */
export type Preview = { width: number; height: number; webp: Uint8Array };

export type FileStoreOptions = {
  storages: Storages;
  /** Null for no limit. */
  maxFileBytes: number | null;
  /** For all files of one workspace together; null for no limit. */
  workspaceBytes: number | null;
  /** Null for an image that gets no preview. Handed in, so that only the server loads what it takes. */
  makePreview?: (size: number, open: () => Promise<Uint8Array>) => Promise<Preview | null>;
  /** Told about failures that the caller is not told about. */
  onError?: (message: string, err: unknown) => void;
};

export type UploadInput = {
  taskId: string;
  name: string;
  /** In bytes, when the sender says so. */
  size: number | null;
  body: AsyncIterable<Uint8Array>;
  /** Attaches it to the task; otherwise the caller links to it in a text. */
  attach: boolean;
  /** An `Idempotency-Key`: the same request again answers with the file it already made. */
  key?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Asked when everything has arrived, which may be hours after the request began. */
  mayFinish?: (() => Promise<void>) | undefined;
};

export type UploadedFile = { file: TaskFile; attachment: TaskAttachment | null };

type Running = { scope: string; key: string | null; abort: AbortController };
type Reserved = { done: UploadedFile | null; room: number | null; replaces: string | null };

const inWords = (bytes: number): string =>
  bytes < 1024 ** 3 ? `${Math.floor(bytes / 1024 ** 2)} MB` : `${Number((bytes / 1024 ** 3).toFixed(1))} GB`;

const tooLarge = (max: number) =>
  new ServiceError("too_large", `This file is too large. The limit is ${inWords(max)}.`, { maxBytes: max });
const workspaceFull = (max: number) =>
  new ServiceError(
    "too_large",
    `There is no room left for files in this workspace. It may have ${inWords(max)} in total.`,
  );
const missing = () => new ServiceError("unavailable", "This file is missing from the storage of the server");
const replaced = () => new ServiceError("conflict", "The same upload was started again");

const scopeOf = (ctx: Ctx): string => `${ctx.workspace.id} ${ctx.idempotencyScope ?? ctx.actor}`;

async function readAll({ size, stream }: Download): Promise<Uint8Array> {
  const out = new Uint8Array(size);
  let at = 0;
  for await (const chunk of stream) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/**
 * Stores the contents of files and removes them. No lock and no database connection is held while
 * contents are on their way: an upload first writes a `pending` row, then stores, then makes the row
 * `ready` in a second transaction that checks once more what the first one did.
 */
export class FileStore {
  private readonly running = new Map<string, Running>();
  /** What `cleanUpArchived` has done already; the rows cannot say so. */
  private readonly erased = new Set<string>();

  constructor(private readonly options: FileStoreOptions) {}

  get enabled(): boolean {
    return this.options.storages.active !== null;
  }

  /** Whether files that are here can be read, which may be so without a place for new ones. */
  get canOpen(): boolean {
    return !this.options.storages.isEmpty;
  }

  get maxFileBytes(): number | null {
    return this.options.maxFileBytes;
  }

  async upload(ctx: Ctx, input: UploadInput): Promise<UploadedFile> {
    const { active: storage } = this.options.storages;
    if (!storage) throw new ServiceError("files_off", "Files are turned off on this server");
    const { maxFileBytes } = this.options;
    if (maxFileBytes !== null && (input.size ?? 0) > maxFileBytes) throw tooLarge(maxFileBytes);
    const scope = scopeOf(ctx);
    const key = input.key ?? null;
    // One that is sent again takes the place of the first try.
    const others = [...this.running.values()].filter(
      (run) => run.scope === scope && (key === null || run.key !== key),
    );
    if (others.length >= MAX_AT_ONCE) {
      throw new ServiceError("busy", `Only ${MAX_AT_ONCE} uploads at once. Try again when one is done.`);
    }

    const id = randomUUID();
    const abort = new AbortController();
    this.running.set(id, { scope, key, abort });
    try {
      const { done, room, replaces } = await this.reserve(ctx, id, storage, input);
      if (done) return done;
      // The sender gave up on the first try, or there would be no second one. The database says which of
      // the two came later, so they never end each other.
      if (replaces) this.running.get(replaces)?.abort.abort(replaced());
      try {
        return await this.receive(ctx, id, storage, input, room, abort);
      } catch (err) {
        await this.discard(asServer(ctx), id, storage).catch((failure: unknown) =>
          this.options.onError?.("an unfinished upload is left for the clean-up", failure),
        );
        throw err;
      }
    } finally {
      this.running.delete(id);
    }
  }

  private async isArchived(ctx: Ctx): Promise<boolean> {
    const W = schema.workspaces;
    const [row] = await ctx.ws.select({ at: W.archivedAt }).from(W).limit(1);
    return row?.at != null;
  }

  /** Writes the row of an upload that may begin, or finds the file the same request made before. */
  private async reserve(ctx: Ctx, id: string, storage: FileStorage, input: UploadInput): Promise<Reserved> {
    const { key, attach } = input;
    const name = cleanFileName(input.name);
    return await tx(ctx, async (ctx) => {
      const { id: taskId } = await requireTaskRow(ctx, input.taskId);
      const nowIso = ctx.now().toISOString();
      const actor = ctx.idempotencyScope ?? ctx.actor;
      let replaces: string | null = null;
      if (key !== undefined) {
        const requestHash = idempotencyHash("file", { taskId, name, size: input.size, attach });
        await lockIdempotencyKey(ctx, actor, key);
        await this.lockRoom(ctx);
        const mine = and(eq(K.actor, actor), eq(K.key, key));
        const [before] = await ctx.ws.select().from(K).where(mine).limit(1);
        if (before && (before.kind !== "file" || before.requestHash !== requestHash)) {
          throw idempotencyConflict();
        }
        if (before) {
          const [row] = await ctx.ws.select().from(F).where(eq(F.id, before.rowId)).for("update");
          if (row?.status === "ready") {
            const attachment = attach ? await attachmentOf(ctx, row.id, taskId) : null;
            return { done: { file: toTaskFile(row), attachment }, room: null, replaces };
          }
          await letGo(ctx, before.rowId);
          replaces = before.rowId;
          await ctx.ws.update(K).set({ rowId: id, createdAt: nowIso }).where(mine);
        } else {
          const row = { actor, key, kind: "file", rowId: id, requestHash, createdAt: nowIso };
          await ctx.ws.insert(K).values(row);
        }
      }
      await this.lockRoom(ctx);
      const room = await this.roomLeft(ctx, input.size ?? 0);
      await ctx.ws.insert(F).values({
        id,
        storage: storage.kind,
        name,
        size: input.size ?? 0,
        deleteAfter: new Date(ctx.now().getTime() + PENDING_MS).toISOString(),
        createdBy: ctx.actor,
        createdByUserId: ctx.userId,
        createdAt: nowIso,
      });
      return { done: null, room, replaces };
    });
  }

  /** Only one upload at a time decides whether there is room for it. */
  private async lockRoom(ctx: Ctx): Promise<void> {
    if (this.options.workspaceBytes !== null) await lockFileStorage(ctx);
  }

  /**
   * What one more file may take beside all others, also those still arriving; null for no limit. The
   * caller has locked the room.
   */
  private async roomLeft(ctx: Ctx, wanted: number, ownId = ""): Promise<number | null> {
    const { workspaceBytes } = this.options;
    if (workspaceBytes === null) return null;
    const [row] = await ctx.ws
      .select({ used: sql<string>`coalesce(sum(${F.size}), 0)` })
      .from(F)
      .where(and(ne(F.status, "deleting"), ne(F.id, ownId)));
    const room = workspaceBytes - Number(row?.used ?? 0);
    if (room <= 0 || wanted > room) throw workspaceFull(workspaceBytes);
    return room;
  }

  /** Stores what arrives, and then makes it a file. */
  private async receive(
    ctx: Ctx,
    id: string,
    storage: FileStorage,
    input: UploadInput,
    room: number | null,
    abort: AbortController,
  ): Promise<UploadedFile> {
    const signal = input.signal ? AbortSignal.any([input.signal, abort.signal]) : abort.signal;
    const key = storageKeyOf(ctx.workspace.id, id);
    const { maxFileBytes, workspaceBytes } = this.options;
    const head = new Uint8Array(HEAD_BYTES);
    let size = 0;
    async function* watched(): AsyncGenerator<Uint8Array> {
      for await (const chunk of untilAborted(input.body, signal)) {
        if (size < HEAD_BYTES) head.set(chunk.subarray(0, HEAD_BYTES - size), size);
        size += chunk.byteLength;
        if (maxFileBytes !== null && size > maxFileBytes) throw tooLarge(maxFileBytes);
        if (workspaceBytes !== null && size > (room ?? 0)) throw workspaceFull(workspaceBytes);
        yield chunk;
      }
      if (input.size !== null && size !== input.size) {
        throw new ServiceError("invalid", "The file did not arrive completely");
      }
    }
    const stored = await storage.put({ key, body: watched(), size: input.size, signal });
    const contentType = contentTypeOf(head.subarray(0, Math.min(size, HEAD_BYTES)));
    const preview = isSafeImage(contentType) ? await this.storePreview(storage, key, stored.size) : null;
    signal.throwIfAborted();
    await input.mayFinish?.();

    return await tx(ctx, async (ctx) => {
      const task = input.attach ? await lockTask(ctx, input.taskId) : null;
      if (input.size === null) {
        await this.lockRoom(ctx);
        await this.roomLeft(ctx, stored.size, id);
      }
      const [row] = await ctx.ws
        .select()
        .from(F)
        .where(and(eq(F.id, id), eq(F.status, "pending")))
        .for("update");
      if (!row) throw replaced();
      // A text may name it already; it was saved before this got the lock, or it finds the file ready.
      const isUsed = await announceFile(ctx, id);
      const ready = {
        status: "ready" as const,
        contentType,
        ...stored,
        ...preview,
        deleteAfter: isUsed ? null : new Date(ctx.now().getTime() + NEVER_USED_MS).toISOString(),
      };
      await ctx.ws.update(F).set(ready).where(eq(F.id, id));
      const attachment = task ? await attachInTx(ctx, task, id) : null;
      return { file: toTaskFile({ ...row, ...ready }), attachment };
    });
  }

  /** Makes and stores the small image. The file is safe by now, so a failure only means it has none. */
  private async storePreview(
    storage: FileStorage,
    key: string,
    size: number,
  ): Promise<Pick<FileRow, "width" | "height" | "previewSize"> | null> {
    try {
      const preview = await this.options.makePreview?.(size, async () => {
        const original = await storage.get(key);
        if (!original) throw new Error("The original is not in the storage");
        return await readAll(original);
      });
      if (!preview) return null;
      const { width, height, webp } = preview;
      const body = (async function* () {
        yield webp;
      })();
      await storage.put({ key: previewKeyOf(key), body, size: webp.byteLength });
      return { width, height, previewSize: webp.byteLength };
    } catch (err) {
      this.options.onError?.("an image has no preview", err);
      return null;
    }
  }

  /**
   * Removes an upload that did not work out. The database decides: when the last step did go through
   * and only its answer was lost, the file is `ready` and stays.
   */
  private async discard(ctx: Ctx, id: string, storage: FileStorage): Promise<void> {
    if (await this.isArchived(ctx)) {
      // Rows stay as they are there. This one can only have become `ready` before now.
      const [row] = await ctx.ws.select({ status: F.status }).from(F).where(eq(F.id, id)).limit(1);
      if (row?.status !== "ready") await this.eraseContents(ctx, id, storage);
      return;
    }
    const mine = await tx(ctx, async (ctx) => {
      const goes = await letGo(ctx, id);
      if (goes) await ctx.ws.delete(K).where(and(eq(K.kind, "file"), eq(K.rowId, id)));
      return goes;
    });
    if (mine) await this.erase(ctx, id, storage);
  }

  /** Removes the contents of a file that is `deleting`, then its row; a failure leaves the row for later. */
  private async erase(ctx: Ctx, id: string, storage: FileStorage): Promise<void> {
    await this.eraseContents(ctx, id, storage);
    await tx(ctx, async (ctx) => {
      await ctx.ws.delete(F).where(and(eq(F.id, id), eq(F.status, "deleting")));
    });
  }

  private async eraseContents(ctx: Ctx, id: string, storage: FileStorage): Promise<void> {
    const key = storageKeyOf(ctx.workspace.id, id);
    await storage.delete(previewKeyOf(key));
    await storage.delete(key);
  }

  /**
   * Removes what broken uploads left of an archived workspace. Nothing is written to its rows, so they
   * go once it is back; its files all stay.
   */
  async cleanUpArchived(ctx: Ctx): Promise<void> {
    const due = and(ne(F.status, "ready"), lte(F.deleteAfter, ctx.now().toISOString()));
    for (const { id, storage } of await ctx.ws.select().from(F).where(due)) {
      const place = storage as FileStorage["kind"];
      if (this.running.has(id) || this.erased.has(id) || !this.options.storages.has(place)) continue;
      try {
        await this.eraseContents(ctx, id, this.options.storages.of(place));
        this.erased.add(id);
      } catch (err) {
        this.options.onError?.("what an upload left could not be removed", err);
      }
    }
  }

  /** A file of this workspace that can be read. */
  async find(ctx: Ctx, id: string): Promise<FileRow | null> {
    const [row] = await ctx.ws
      .select()
      .from(F)
      .where(and(eq(F.id, id), eq(F.status, "ready")))
      .limit(1);
    return row ?? null;
  }

  async open(row: FileRow, opts: { preview?: boolean } = {}): Promise<Download> {
    const key = storageKeyOf(row.workspaceId, row.id);
    const storage = this.options.storages.of(row.storage as FileStorage["kind"]);
    const found = await storage.get(opts.preview ? previewKeyOf(key) : key);
    if (!found) throw missing();
    return found;
  }

  /** All of a file that is small enough to hold, or of its preview. */
  async read(row: FileRow, opts: { preview?: boolean } = {}): Promise<Uint8Array> {
    return await readAll(await this.open(row, opts));
  }

  /**
   * A piece of a text from a byte on, and where the next one starts; null at the end. Its text is null when
   * this piece is no text after all: only the start of a file decided what it is called.
   */
  async readText(
    row: FileRow,
    { offset, maxBytes }: { offset: number; maxBytes: number },
  ): Promise<{ text: string | null; next: number | null }> {
    if (offset >= row.size) return { text: "", next: null };
    const storage = this.options.storages.of(row.storage as FileStorage["kind"]);
    const last = Math.min(offset + maxBytes, row.size) - 1;
    const found = await storage.get(storageKeyOf(row.workspaceId, row.id), { first: offset, last });
    if (!found) throw missing();
    const bytes = await readAll(found);
    const [start, end] = wholeCharacters(bytes, { isStart: offset === 0, isEnd: last === row.size - 1 });
    const next = offset + end;
    return {
      text: textOf(bytes.subarray(start, end)),
      next: next < row.size ? next : null,
    };
  }

  /**
   * Removes files nothing uses, some days after their last use, and what broken uploads left. Whether
   * something uses a file is asked only once it is locked, so a text that was saved a moment ago
   * always counts.
   */
  async cleanUp(ctx: Ctx): Promise<number> {
    const now = ctx.now();
    const nowIso = now.toISOString();
    const used = sql`exists (select 1 from ${R} where ${R.workspaceId} = ${F.workspaceId} and ${R.fileId} = ${F.id})`;
    await tx(ctx, async (ctx) => {
      const later = new Date(now.getTime() + NO_LONGER_USED_MS).toISOString();
      const ready = eq(F.status, "ready");
      await ctx.ws
        .update(F)
        .set({ deleteAfter: later })
        .where(and(ready, isNull(F.deleteAfter), sql`not ${used}`));
      await ctx.ws
        .update(F)
        .set({ deleteAfter: null })
        .where(and(ready, isNotNull(F.deleteAfter), used));
    });
    const due = lte(F.deleteAfter, nowIso);
    let removed = 0;
    for (const { id, storage } of await ctx.ws.select().from(F).where(due)) {
      if (this.running.has(id)) continue;
      const place = storage as FileStorage["kind"];
      // It goes once its storage is set up again.
      if (!this.options.storages.has(place)) continue;
      const goes = await tx(ctx, async (ctx) => {
        const [row] = await ctx.ws
          .select({ status: F.status })
          .from(F)
          .where(and(eq(F.id, id), due))
          .for("update", { skipLocked: true });
        if (!row) return false;
        if (row.status !== "ready") return await letGo(ctx, id);
        const [ref] = await ctx.ws.select({ id: R.id }).from(R).where(eq(R.fileId, id)).limit(1);
        await ctx.ws
          .update(F)
          .set(ref ? { deleteAfter: null } : { status: "deleting" })
          .where(eq(F.id, id));
        return !ref;
      });
      if (!goes) continue;
      try {
        await this.erase(ctx, id, this.options.storages.of(place));
        removed += 1;
      } catch (err) {
        this.options.onError?.("a file could not be removed and stays for the next try", err);
      }
    }
    return removed;
  }

  /** Removes unfinished files a crash left in the folder; they belong to no row. */
  async removeUnfinished(now: Date): Promise<number> {
    return await this.options.storages.removeUnfinished(now);
  }

  /** Ends all uploads, for when the server stops. */
  stop(): void {
    const stopping = new ServiceError("unavailable", "The server is stopping");
    for (const { abort } of this.running.values()) abort.abort(stopping);
  }
}

/**
 * Gives up a file that never became `ready`, with whatever names it already. False when it did become
 * ready, or is gone.
 */
async function letGo(ctx: Ctx, id: string): Promise<boolean> {
  const goes = { status: "deleting" as const, deleteAfter: ctx.now().toISOString() };
  const result = await ctx.ws
    .update(F)
    .set(goes)
    .where(and(eq(F.id, id), ne(F.status, "ready")));
  if (!result.rowCount) return false;
  await ctx.ws.delete(R).where(eq(R.fileId, id));
  return true;
}

function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Where the first and the last whole character of a piece of UTF-8 begin and end. */
function wholeCharacters(bytes: Uint8Array, { isStart, isEnd }: { isStart: boolean; isEnd: boolean }) {
  const goesOn = (at: number) => ((bytes[at] ?? 0) & 0xc0) === 0x80;
  let start = 0;
  if (!isStart) while (start < 3 && goesOn(start)) start += 1;
  let end = bytes.length;
  if (!isEnd) {
    let last = end - 1;
    while (last > end - 4 && goesOn(last)) last -= 1;
    const lead = bytes[last] ?? 0;
    const length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    // Never nothing at all, whatever the bytes are, or reading on would not get any further.
    if (last + length > end && last > start) end = last;
  }
  return [start, end] as const;
}

/** Passes a body on until the signal says stop, also while nothing arrives. */
async function* untilAborted(
  body: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const chunks = body[Symbol.asyncIterator]();
  // One waiting promise at a time: racing each chunk against the signal would keep them all in memory.
  let fail: ((reason: unknown) => void) | undefined;
  const stop = () => fail?.(signal.reason);
  signal.addEventListener("abort", stop);
  let finished = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const next = await new Promise<IteratorResult<Uint8Array>>((resolve, reject) => {
        fail = reject;
        chunks.next().then(resolve, reject);
      });
      if (next.done) {
        finished = true;
        return;
      }
      yield next.value;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    if (!finished) void Promise.resolve(chunks.return?.()).catch(() => {});
  }
}
