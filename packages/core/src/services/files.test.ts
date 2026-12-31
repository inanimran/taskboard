import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import {
  createApiToken,
  removeWorkspaceMember,
  revokeAnyApiToken,
  setWorkspaceArchived,
} from "@taskboard/platform";
import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type ChangeEvent, type Ctx, createCtx } from "../ctx";
import { fileLinkOf } from "../fileLinks";
import {
  attachFile,
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createComment,
  createTask,
  deleteComment,
  deleteTask,
  duplicateTask,
  getTask,
  listActivity,
  listComments,
  listTrash,
  moveTask,
  purgeTrash,
  removeAttachment,
  reopenTask,
  restoreAttachment,
  restoreBatch,
  restoreTask,
  updateComment,
  updateTask,
} from "../index";
import { previewKeyOf, storageFull, storageKeyOf } from "../storage";
import { createTestCtx, createTestFiles, MemoryStorage, testDb } from "../testing";

const DAY = 86_400_000;
const F = schema.files;

async function setup(options: Parameters<typeof createTestFiles>[0] = {}) {
  const { db } = await useTestDb();
  const time = { now: Date.parse("2026-01-10T09:00:00.000Z") };
  const events: ChangeEvent[] = [];
  const onChange = (event: ChangeEvent) => events.push(event);
  const ctx = await createTestCtx({ db, now: () => new Date(time.now), onChange });
  const board = await createBoard(ctx, { name: "Work" });
  const task = await createTask(ctx, { boardId: board.id, title: "One" });
  const files = createTestFiles(options);
  const rows = () => testDb(ctx).select().from(F);
  /** Lets days pass with a clean-up on each; the server does it every hour. */
  const pass = async (days: number) => {
    let removed = 0;
    for (let i = 0; i < days; i++) {
      time.now += DAY;
      removed += await files.store.cleanUp(ctx);
    }
    return removed;
  };
  const link = async () => fileLinkOf((await files.upload(ctx, task.id, { attach: false })).file.id);
  return { db, ctx, board, task, time, events, rows, pass, link, ...files };
}

const never = () => new Promise<never>(() => {});
/** A body that waits after its first part, until `go` or for ever. */
function slowly(first: string, rest = "") {
  let go = () => {};
  const gone = new Promise<void>((resolve) => {
    go = resolve;
  });
  let started = () => {};
  const arrived = new Promise<void>((resolve) => {
    started = resolve;
  });
  const encode = (text: string) => new TextEncoder().encode(text);
  async function* body() {
    yield encode(first);
    started();
    await gone;
    if (rest) yield encode(rest);
  }
  return { body: body(), size: first.length + rest.length, go: () => go(), arrived };
}

describe("attachments", () => {
  it("adds one with its history and an event, and takes it to the trash and back", async () => {
    const { ctx, task, board, events, upload, storage } = await setup();
    events.length = 0;
    const { file, attachment } = await upload(ctx, task.id, { name: "../plan.txt", text: "Hello" });
    expect(file).toMatchObject({ name: "plan.txt", contentType: "text/plain", size: 5, hasPreview: false });
    expect(events.map(({ entity, id, action }) => [entity, id, action])).toEqual([
      ["task", task.id, "updated"],
    ]);
    if (!attachment) throw new Error("not attached");
    expect((await getTask(ctx, task.id))?.attachments).toEqual([attachment]);

    events.length = 0;
    await removeAttachment(ctx, attachment.id);
    expect((await getTask(ctx, task.id))?.attachments).toEqual([]);
    const { items } = await listTrash(ctx, { type: "attachment" });
    expect(items).toMatchObject([
      {
        type: "attachment",
        label: "plan.txt",
        taskTitle: "One",
        boardName: board.name,
        identifier: task.identifier,
        canRestore: true,
      },
    ]);
    expect(await restoreBatch(ctx, items[0]?.batchId ?? "")).toEqual({ restored: { attachment: 1 } });
    expect((await getTask(ctx, task.id))?.attachments).toEqual([attachment]);
    expect(events).toHaveLength(2);
    expect((await listActivity(ctx, { taskId: task.id, limit: 3 })).map((entry) => entry.action)).toEqual([
      "task.attachment_restored",
      "task.attachment_removed",
      "task.attachment_added",
    ]);
    expect(storage.files.size).toBe(1);
  });

  it("attaches one file to several tasks, once each", async () => {
    const { ctx, task, board, upload } = await setup();
    const other = await createTask(ctx, { boardId: board.id, title: "Two" });
    const { file, attachment } = await upload(ctx, task.id);
    expect(await attachFile(ctx, task.id, file.id)).toEqual(attachment);
    const second = await attachFile(ctx, other.id, file.id);
    expect(second.id).not.toBe(attachment?.id);
    // Attached again after it went to the trash, so there is nothing left to bring back.
    await removeAttachment(ctx, second.id);
    await attachFile(ctx, other.id, file.id);
    await expect(restoreAttachment(ctx, second.id)).rejects.toMatchObject({ code: "conflict" });
    expect((await getTask(ctx, other.id))?.attachments).toHaveLength(1);
  });

  it("does not bring one back on a task that is in the trash itself", async () => {
    const { ctx, task, upload } = await setup();
    const { attachment } = await upload(ctx, task.id);
    await removeAttachment(ctx, attachment?.id ?? "");
    await deleteTask(ctx, task.id);
    await expect(restoreAttachment(ctx, attachment?.id ?? "")).rejects.toMatchObject({ code: "conflict" });
    await restoreTask(ctx, task.id);
    expect((await getTask(ctx, task.id))?.attachments).toEqual([]);
    await restoreAttachment(ctx, attachment?.id ?? "");
    expect((await getTask(ctx, task.id))?.attachments).toHaveLength(1);
  });

  it("copies what a task uses when it is duplicated or repeats, and never the contents", async () => {
    const { ctx, board, storage, upload, pass } = await setup();
    const source = await createTask(ctx, {
      boardId: board.id,
      title: "Weekly",
      dueAt: "2026-01-10",
      recurrence: "weekly",
    });
    const child = await createTask(ctx, { parentTaskId: source.id, title: "Below" });
    const { file } = await upload(ctx, child.id);
    const inNotes = await upload(ctx, source.id, { attach: false });
    await updateTask(ctx, source.id, { notes: `![](${fileLinkOf(inNotes.file.id)})` });
    const removed = await upload(ctx, source.id);
    await removeAttachment(ctx, removed.attachment?.id ?? "");

    const { task: copy } = await duplicateTask(ctx, source.id);
    expect(copy.files?.map(({ id }) => id)).toEqual([inNotes.file.id]);
    expect(copy.attachments).toEqual([]);
    const { spawned } = await completeTask(ctx, source.id);
    expect(spawned?.files?.map(({ id }) => id)).toEqual([inNotes.file.id]);
    expect(storage.files.size).toBe(3);

    // Taking the occurrence back takes only its references.
    await reopenTask(ctx, source.id, undefined, { undoCompletion: true });
    await deleteTask(ctx, source.id);
    await pass(31);
    await purgeTrash(ctx);
    await pass(8);
    // The copies still use two of them.
    expect([...storage.files.keys()].map((key) => key.split("/").at(-1)).sort()).toEqual(
      [file.id, inNotes.file.id].sort(),
    );
  });

  it("counts a file on the next occurrence as work that undo must not throw away", async () => {
    const { ctx, board, upload } = await setup();
    const source = await createTask(ctx, {
      boardId: board.id,
      dueAt: "2026-01-10",
      recurrence: "daily",
    });
    const { spawned } = await completeTask(ctx, source.id);
    await upload(ctx, spawned?.id ?? "");
    const undo = reopenTask(ctx, source.id, undefined, { undoCompletion: true });
    await expect(undo).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("links in texts", () => {
  it("follows the notes and comments as they change", async () => {
    const { ctx, task, link } = await setup();
    const [first, second] = [await link(), await link()];
    const idsOf = (files?: { id: string }[]) => files?.map(({ id }) => fileLinkOf(id));
    let saved = await updateTask(ctx, task.id, { notes: `![a](${first}) and again ${first}` });
    expect(idsOf(saved.files)).toEqual([first]);
    saved = await updateTask(ctx, task.id, { notes: `![b](https://tasks.example${second}?download=1)` });
    expect(idsOf(saved.files)).toEqual([second]);
    const comment = await createComment(
      ctx,
      task.id,
      `See ${first.toUpperCase().replace("/API/V1/FILES", "/api/v1/files")}`,
    );
    expect(idsOf(comment.files)).toEqual([first]);
    expect(idsOf((await listComments(ctx, task.id))[0]?.files)).toEqual([first]);
    expect(idsOf((await updateComment(ctx, comment.id, "Nothing")).files)).toEqual([]);
    expect(idsOf((await getTask(ctx, task.id))?.files)).toEqual([second]);
    // A new task can link to a file as well.
    const made = await createTask(ctx, { title: "New", notes: first });
    expect(idsOf(made.files)).toEqual([first]);
  });

  it("makes nothing of a link to a file that is elsewhere, and waits for one that is not finished", async () => {
    const { ctx, db, task, link, upload, rows, events, pass } = await setup();
    const other = await createTestCtx({
      db,
      actor: "robin",
      workspace: { id: "other", slug: "other", name: "Other", timezone: "UTC" },
    });
    const elsewhere = await createTask(other, { title: "Theirs", notes: await link() });
    expect(elsewhere.files).toEqual([]);
    const held = slowly("part");
    const running = upload(ctx, task.id, { ...held, size: null, attach: false });
    await held.arrived;
    const [pending] = (await rows()).filter((row) => row.status === "pending");
    const early = await updateTask(ctx, task.id, { notes: fileLinkOf(pending?.id ?? "") });
    expect(early.files).toEqual([]);
    // The text was saved first, and uses the file all the same once it is here.
    held.go();
    events.length = 0;
    const { file } = await running;
    expect((await getTask(ctx, task.id))?.files).toEqual([file]);
    expect(events).toMatchObject([{ entity: "task", id: task.id, action: "updated" }]);
    await pass(60);
    expect((await getTask(ctx, task.id))?.files).toEqual([file]);
  });

  it("forgets a file whose upload failed, whatever names it", async () => {
    const { ctx, task, link, pass, upload, rows, storage } = await setup();
    const cancel = new AbortController();
    const held = slowly("part");
    const running = upload(ctx, task.id, { ...held, size: null, signal: cancel.signal, key: "k" });
    running.catch(() => {});
    await held.arrived;
    const lost = fileLinkOf((await rows())[0]?.id ?? "");
    const kept = await link();
    await updateTask(ctx, task.id, { notes: `${lost} ${kept}` });
    await createComment(ctx, task.id, lost);
    const { task: copy } = await duplicateTask(ctx, task.id);
    cancel.abort(new Error("cancelled"));
    await expect(running).rejects.toThrow("cancelled");
    for (const { id } of [task, copy]) {
      expect((await getTask(ctx, id))?.files?.map(({ id }) => fileLinkOf(id))).toEqual([kept]);
    }
    expect(await rows()).toHaveLength(1);

    // The same after a crash, when nobody is left to say that it failed.
    const id = "00000000-0000-4000-8000-000000000003";
    const deleteAfter = "2026-01-10T11:00:00.000Z";
    await ctx.ws.insert(F).values({ id, storage: "local", name: "x", size: 1, deleteAfter });
    await updateTask(ctx, task.id, { notes: fileLinkOf(id) });
    expect(await pass(1)).toBe(1);
    expect((await rows()).map((row) => fileLinkOf(row.id))).toEqual([kept]);
    expect(storage.files.size).toBe(1);
  });
});

describe("the clean-up", () => {
  it("keeps what anything uses, live or in the trash, and removes the rest in time", async () => {
    const { ctx, board, task, pass, storage, upload, link } = await setup();
    const attached = await upload(ctx, task.id);
    const comment = await createComment(ctx, task.id, await link());
    const trashed = await createTask(ctx, { boardId: board.id, notes: await link() });
    await deleteTask(ctx, trashed.id);
    await deleteComment(ctx, comment.id);
    expect(await pass(24)).toBe(0);
    await removeAttachment(ctx, attached.attachment?.id ?? "");
    expect(await pass(5)).toBe(0);
    await purgeTrash(ctx);
    expect(await pass(2)).toBe(0);
    // The task and the comment have been in the trash for a month by now.
    await purgeTrash(ctx);
    expect(await pass(6)).toBe(0);
    expect(await pass(2)).toBe(2);
    expect(await pass(16)).toBe(0);
    await purgeTrash(ctx);
    expect(await pass(8)).toBe(1);
    expect(storage.files.size).toBe(0);
    expect(await ctx.ws.select().from(F)).toEqual([]);
  });

  it("gives a month to finish the text that will link to it", async () => {
    const { ctx, task, pass, link } = await setup();
    const [late, never] = [await link(), await link()];
    expect(await pass(29)).toBe(0);
    expect((await updateTask(ctx, task.id, { notes: late })).files).toHaveLength(1);
    expect(await pass(2)).toBe(1);
    expect((await updateTask(ctx, task.id, { notes: `${late} ${never}` })).files).toHaveLength(1);
  });

  it("gives a week to bring back a link, counted from its last use", async () => {
    const { ctx, task, pass, link } = await setup();
    const file = await link();
    await updateTask(ctx, task.id, { notes: file });
    await pass(20);
    await updateTask(ctx, task.id, { notes: null });
    expect(await pass(6)).toBe(0);
    expect((await updateTask(ctx, task.id, { notes: file })).files).toHaveLength(1);
    expect(await pass(20)).toBe(0);
    await updateTask(ctx, task.id, { notes: null });
    expect(await pass(8)).toBe(1);
    expect((await updateTask(ctx, task.id, { notes: file })).files).toEqual([]);
  });

  it("tries again when the storage did not answer, and waits for one that is not set up", async () => {
    const { ctx, task, pass, storage, upload, rows, store, time } = await setup();
    await upload(ctx, task.id, { attach: false });
    time.now += 31 * DAY;
    storage.failNext = { on: "delete", error: new Error("no answer") };
    expect(await store.cleanUp(ctx)).toBe(0);
    expect(await rows()).toMatchObject([{ status: "deleting" }]);
    expect(await store.cleanUp(ctx)).toBe(1);

    const other = createTestFiles({ storage: new MemoryStorage("s3") });
    const { file } = await other.upload(ctx, task.id, { attach: false });
    expect(await pass(31)).toBe(0);
    const row = await store.find(ctx, file.id);
    if (!row) throw new Error("missing");
    await expect(store.open(row)).rejects.toMatchObject({ code: "unavailable" });
    expect(await other.store.cleanUp(ctx)).toBe(1);
  });

  it("removes what a crash left after two hours, but not an upload that still runs", async () => {
    const { ctx, task, time, store, rows, upload } = await setup();
    const held = slowly("a", "b");
    const running = upload(ctx, task.id, held);
    await held.arrived;
    await ctx.ws.insert(F).values({
      id: "crashed",
      storage: "local",
      name: "x",
      size: 1,
      deleteAfter: new Date(time.now + 2 * 3_600_000).toISOString(),
    });
    // Ids that are no UUIDs cannot be in the storage, so this one is made to look like one.
    const id = "00000000-0000-4000-8000-000000000001";
    await testDb(ctx).update(F).set({ id }).where(eq(F.id, "crashed"));
    expect(await store.cleanUp(ctx)).toBe(0);
    time.now += 5 * 3_600_000;
    expect(await store.cleanUp(ctx)).toBe(1);
    held.go();
    await running;
    expect(await rows()).toMatchObject([{ status: "ready", size: 2 }]);
  });
});

describe("an upload", () => {
  const nothingLeft = async ({
    rows,
    storage,
    ctx,
  }: Pick<Awaited<ReturnType<typeof setup>>, "rows" | "storage" | "ctx">) => {
    expect(await rows()).toEqual([]);
    expect(storage.files.size).toBe(0);
    expect(await ctx.ws.select().from(schema.idempotencyKeys)).toEqual([]);
  };

  it("leaves nothing behind when it is cancelled, cut short, too large or finds a full disk", async () => {
    const world = await setup({ maxFileBytes: 10 });
    const { ctx, task, upload, storage } = world;
    const cancel = new AbortController();
    const held = slowly("abc", "def");
    const cancelled = upload(ctx, task.id, { ...held, signal: cancel.signal, key: "k" });
    await held.arrived;
    cancel.abort(new Error("cancelled"));
    await expect(cancelled).rejects.toThrow("cancelled");
    await nothingLeft(world);

    await expect(upload(ctx, task.id, { size: 9, text: "short" })).rejects.toMatchObject({ code: "invalid" });
    await nothingLeft(world);
    await expect(upload(ctx, task.id, { text: "far too long" })).rejects.toMatchObject({
      code: "too_large",
      details: { maxBytes: 10 },
    });
    await expect(upload(ctx, task.id, { text: "far too long", size: null })).rejects.toMatchObject({
      code: "too_large",
    });
    await nothingLeft(world);
    storage.failNext = { on: "put", error: storageFull() };
    await expect(upload(ctx, task.id, { key: "full" })).rejects.toMatchObject({ code: "storage_full" });
    await nothingLeft(world);
    expect((await listActivity(ctx, { taskId: task.id, limit: 9 })).map(({ action }) => action)).toEqual([
      "task.created",
    ]);
    // The key of an upload that failed can be used again.
    expect((await upload(ctx, task.id, { key: "full" })).attachment).not.toBeNull();
  });

  it("makes no file for somebody who lost access while it arrived", async () => {
    const { db, ctx, task, rows, storage } = await setup();
    const owner = await createTestCtx({ db, actor: "owner", role: "owner" });
    const opts = { actorId: String(owner.userId) };
    const workspaceId = ctx.workspace.id;
    const files = createTestFiles({ storage });
    const cases: [string, (sam: Ctx, keyId: string) => Promise<unknown>, string][] = [
      [
        "a removal",
        (sam) =>
          removeWorkspaceMember(
            db,
            { workspaceId, userId: String(sam.userId) },
            { ...opts, now: new Date() },
          ),
        "not_found",
      ],
      [
        "a stopped key",
        (_sam, id) => revokeAnyApiToken(db, { ...opts, workspaceId, id }, new Date()),
        "unauthorized",
      ],
      ["a second look", async () => {}, "unauthorized"],
    ];
    for (const [what, end, code] of cases) {
      const sam = await createTestCtx({ db, actor: `sam ${cases.findIndex(([name]) => name === what)}` });
      const { record } = await createApiToken(
        db,
        { userId: String(sam.userId), workspaceId },
        what,
        new Date(),
      );
      const agent = createCtx({ ...sam, db, actor: `token:${what}`, role: null, keyId: record.id });
      const held = slowly("a", "b");
      const mayFinish = async () => {
        if (what === "a second look") throw Object.assign(new Error("signed out"), { code });
      };
      const running = files.upload(agent, task.id, { ...held, mayFinish });
      running.catch(() => {});
      await held.arrived;
      await end(sam, record.id);
      held.go();
      await expect(running, what).rejects.toMatchObject({
        code: what === "a removal" ? "unauthorized" : code,
      });
      expect(await rows(), what).toEqual([]);
      expect(storage.files.size, what).toBe(0);
    }
    // An archived workspace is not written to at all, so its row goes once it is back; the contents go now.
    const held = slowly("a", "b");
    const running = files.upload(ctx, task.id, held);
    running.catch(() => {});
    await held.arrived;
    await setWorkspaceArchived(db, workspaceId, true, opts);
    held.go();
    await expect(running).rejects.toMatchObject({ code: "workspace_archived" });
    expect(await rows()).toMatchObject([{ status: "pending" }]);
    expect(storage.files.size).toBe(0);
    // Also what a crash left there, which only the timer finds; a file that is ready stays, used or not.
    const [row] = await rows();
    const key = storageKeyOf(workspaceId, row?.id ?? "");
    storage.files.set(key, new Uint8Array(1));
    storage.files.set(previewKeyOf(key), new Uint8Array(1));
    const ready = "00000000-0000-4000-8000-000000000002";
    const other = { storage: "local", name: "kept", size: 1, deleteAfter: "2020-01-01T00:00:00.000Z" };
    await testDb(ctx)
      .insert(F)
      .values({ ...other, workspaceId, id: ready, status: "ready" });
    storage.files.set(storageKeyOf(workspaceId, ready), new Uint8Array(1));
    await files.store.cleanUpArchived(ctx);
    expect(storage.files.size).toBe(3);
    const inThreeHours = new Date(Date.now() + 3 * 3_600_000);
    await files.store.cleanUpArchived(createCtx({ ...ctx, db, now: () => inThreeHours }));
    expect([...storage.files.keys()]).toEqual([storageKeyOf(workspaceId, ready)]);
    const erase = vi.spyOn(storage, "delete");
    await files.store.cleanUpArchived(createCtx({ ...ctx, db, now: () => inThreeHours }));
    expect(erase).not.toHaveBeenCalled();
    erase.mockRestore();
    expect(await rows()).toHaveLength(2);
    await testDb(ctx).delete(F).where(eq(F.id, ready));
    storage.files.clear();
    await setWorkspaceArchived(db, workspaceId, false, opts);
    const later = createCtx({ ...ctx, db, now: () => inThreeHours });
    expect(await files.store.cleanUp(later)).toBe(1);
    expect(storage.files.size).toBe(0);
  });

  it("makes one file for the same key, however often and whenever it comes", async () => {
    const { ctx, task, upload, rows, storage } = await setup();
    const first = await upload(ctx, task.id, { key: "same" });
    // Its answer was lost, so it is sent again; the body does not matter any more.
    const unread = vi.fn(never);
    const again = await upload(ctx, task.id, {
      key: "same",
      body: { [Symbol.asyncIterator]: () => ({ next: unread }) },
      size: 5,
    });
    expect(again).toEqual(first);
    expect(unread).not.toHaveBeenCalled();
    await expect(upload(ctx, task.id, { key: "same", name: "other.txt" })).rejects.toMatchObject({
      code: "idempotency_conflict",
    });
    expect(await rows()).toHaveLength(1);

    // The first try hangs, and nobody told the server.
    const hung = slowly("Hel");
    const lost = upload(ctx, task.id, { key: "hung", body: hung.body });
    lost.catch(() => {});
    await hung.arrived;
    const second = await upload(ctx, task.id, { key: "hung" });
    await expect(lost).rejects.toMatchObject({ code: "conflict" });
    expect(second.file.id).not.toBe(first.file.id);
    // Both at the very same time.
    const both = await Promise.allSettled([1, 2, 3].map(() => upload(ctx, task.id, { key: "twice" })));
    const made = both.flatMap((result) => (result.status === "fulfilled" ? [result.value.file.id] : []));
    expect(new Set(made).size).toBe(1);
    await vi.waitFor(async () => expect(await rows()).toHaveLength(3));
    expect(storage.files.size).toBe(3);
    expect((await getTask(ctx, task.id))?.attachments).toHaveLength(3);
  });

  it("keeps the file when only the answer of the last step was lost", async () => {
    const { ctx, task, upload, rows, storage } = await setup();
    const db = testDb(ctx);
    const transaction = db.transaction.bind(db);
    let runs = 0;
    const broken = vi.spyOn(db, "transaction").mockImplementation(async (...args) => {
      const result = await transaction(...args);
      runs += 1;
      if (runs === 2) throw new Error("connection lost");
      return result;
    });
    onTestFinished(() => broken.mockRestore());
    await expect(upload(ctx, task.id, { key: "k" })).rejects.toThrow("connection lost");
    expect(await rows()).toMatchObject([{ status: "ready" }]);
    expect(storage.files.size).toBe(1);
    expect((await upload(ctx, task.id, { key: "k" })).attachment).not.toBeNull();
    expect(await rows()).toHaveLength(1);
  });

  it("keeps to the total of the workspace with several at once", async () => {
    const { ctx, db, task, upload, rows, storage } = await setup({ workspaceBytes: 12 });
    const held = [slowly("ab", "cde"), slowly("ab", "cde")];
    const running = held.map((part) => upload(ctx, task.id, part));
    await Promise.all(held.map(({ arrived }) => arrived));
    // Ten bytes are spoken for although only four are here.
    await expect(upload(ctx, task.id, { text: "xyz" })).rejects.toMatchObject({ code: "too_large" });
    const small = await upload(ctx, task.id, { text: "xy" });
    held[0]?.go();
    held[1]?.go();
    await Promise.all(running);
    await expect(upload(ctx, task.id, { text: "x" })).rejects.toMatchObject({ code: "too_large" });
    // Another workspace has room of its own.
    const other = await createTestCtx({
      db,
      actor: "robin",
      workspace: { id: "other", slug: "other", name: "Other", timezone: "UTC" },
    });
    await upload(other, (await createTask(other, { title: "Theirs" })).id, { text: "123456789012" });

    // Nobody knows how large these are until they are here, and only one of them fits.
    await removeAttachment(ctx, small.attachment?.id ?? "");
    await testDb(ctx).delete(schema.fileRefs).where(eq(schema.fileRefs.fileId, small.file.id));
    await testDb(ctx).delete(F).where(eq(F.id, small.file.id));
    const unknown = await Promise.allSettled(
      ["x", "y", "z"].map((text) => upload(ctx, task.id, { text: `${text}${text}`, size: null })),
    );
    expect(unknown.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    const used = (await rows()).filter((row) => row.workspaceId === ctx.workspace.id);
    expect(used.reduce((sum, row) => sum + row.size, 0)).toBe(12);
    // Those in the storage are the ones with a row, and `small`, whose row this test took away.
    expect(storage.files.size).toBe((await rows()).length + 1);
  });

  it("runs four at once for one person, who does not hold up others", async () => {
    const { ctx, db, task, upload } = await setup();
    const held = [1, 2, 3, 4].map(() => slowly("a"));
    const running = held.map((part, i) => upload(ctx, task.id, { ...part, key: `k${i}` }));
    await Promise.all(held.map(({ arrived }) => arrived));
    await expect(upload(ctx, task.id)).rejects.toMatchObject({ code: "busy" });
    const sam = await createTestCtx({ db, actor: "sam" });
    await upload(sam, task.id);
    // Trying one of them again is not one more.
    running[0]?.catch(() => {});
    await upload(ctx, task.id, { key: "k0", text: "a" });
    for (const { go } of held) go();
    await Promise.allSettled(running);
    await upload(ctx, task.id);
  });

  it("says no for a task that is not there, or no longer when the file is", async () => {
    const { ctx, task, upload, rows } = await setup();
    await expect(upload(ctx, "missing")).rejects.toMatchObject({ code: "not_found" });
    const held = slowly("a");
    const running = upload(ctx, task.id, held);
    running.catch(() => {});
    await held.arrived;
    await deleteTask(ctx, task.id);
    held.go();
    await expect(running).rejects.toMatchObject({ code: "not_found" });
    expect(await rows()).toEqual([]);
  });

  it("has a preview only when one can be made", async () => {
    const webp = new Uint8Array([1, 2, 3]);
    const makePreview = vi.fn(async (_size: number, open: () => Promise<Uint8Array>) => {
      expect((await open()).byteLength).toBe(6);
      return { width: 30, height: 20, webp };
    });
    const onError = vi.fn();
    const { ctx, task, upload, store, storage } = await setup({ makePreview, onError });
    const { file } = await upload(ctx, task.id, { text: "GIF89a", name: "a.gif" });
    expect(file).toMatchObject({ hasPreview: true, width: 30, height: 20, contentType: "image/gif" });
    const row = await store.find(ctx, file.id);
    if (!row) throw new Error("missing");
    expect((await store.open(row, { preview: true })).size).toBe(3);
    expect((await store.open(row)).size).toBe(6);

    makePreview.mockRejectedValueOnce(new Error("broken"));
    const plain = await upload(ctx, task.id, { text: "GIF89a", name: "b.gif" });
    expect(plain.file).toMatchObject({ hasPreview: false, width: null });
    expect(onError).toHaveBeenCalledOnce();
    await upload(ctx, task.id, { text: "<svg></svg>", name: "c.svg" });
    expect(makePreview).toHaveBeenCalledTimes(2);
    expect(storage.files.size).toBe(4);
  });
});

it("moves with its task, and stays through a change of many tasks", async () => {
  const { ctx, task, upload } = await setup();
  const { attachment } = await upload(ctx, task.id);
  const other = await createBoard(ctx, { name: "Other" });
  await moveTask(ctx, task.id, { boardId: other.id });
  await bulkUpdateTasks(ctx, [task.id], { priority: "high" });
  expect((await getTask(ctx, task.id))?.attachments).toEqual([attachment]);
});
