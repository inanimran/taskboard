import * as schema from "@taskboard/database/schema";
import { eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { type Ctx, tx } from "../ctx";
import { fileLinkOf } from "../fileLinks";
import { createBoard, createTask, getTask, updateTask } from "../index";
import { hold, race, racingCtx, settle, untilWaiting, waiterOf } from "../raceTesting";
import { createTestFiles, testDb } from "../testing";
import { lockTask } from "./locks";

/**
 * A text, an upload and the clean-up that meet at one file. Each of these fails when the lock it is about
 * is taken out.
 */

const F = schema.files;
const R = schema.fileRefs;
const LONG_AGO = "2020-01-01T00:00:00.000Z";

async function setup(options: Parameters<typeof createTestFiles>[0] = {}) {
  const ctx = await racingCtx();
  const board = await createBoard(ctx, { name: "Work" });
  const task = await createTask(ctx, { boardId: board.id, title: "One" });
  const files = createTestFiles(options);
  const rows = () => testDb(ctx).select().from(F);
  const refs = () => testDb(ctx).select().from(R);
  /** A finished file that nothing has used for long enough. */
  const unused = async () => {
    const { file } = await files.upload(ctx, task.id, { attach: false });
    await testDb(ctx).update(F).set({ deleteAfter: LONG_AGO }).where(eq(F.id, file.id));
    return file.id;
  };
  /** An upload on the other connections, of which half is here. */
  const arriving = async (input: { attach?: boolean; key?: string; signal?: AbortSignal } = {}) => {
    let go = () => {};
    const gone = new Promise<void>((resolve) => {
      go = resolve;
    });
    let started = () => {};
    const isHere = new Promise<void>((resolve) => {
      started = resolve;
    });
    async function* body() {
      yield new Uint8Array(2);
      started();
      await gone;
      yield new Uint8Array(2);
    }
    const before = new Set((await rows()).map((row) => row.id));
    const upload = files.upload(waiterOf(ctx), task.id, { attach: false, ...input, body: body(), size: 4 });
    const outcome = settle(upload);
    await isHere;
    const id = (await rows()).find((row) => !before.has(row.id))?.id ?? "";
    return { id, go: () => go(), outcome };
  };
  const save = (id: string | null) => (ctx: Ctx) =>
    updateTask(ctx, task.id, { notes: id === null ? null : fileLinkOf(id) });
  return { ctx, board, task, rows, refs, unused, arriving, save, ...files };
}

it("keeps a file that a text is just being saved with", async () => {
  const { ctx, rows, unused, save, store, storage } = await setup();
  const id = await unused();
  const held = await hold(ctx, save(id));
  const cleaning = settle(store.cleanUp(waiterOf(ctx)));
  // It leaves out what is locked. One that waited would have to decide with what it saw before.
  await Promise.race([cleaning, untilWaiting(ctx, held.pid)]);
  await held.commit();
  expect(await cleaning).toEqual({ value: 0 });
  expect(await rows()).toMatchObject([{ id, status: "ready", deleteAfter: null }]);
  expect(storage.files.size).toBe(1);
});

it("does not let a text use a file that is just being removed", async () => {
  const { ctx, task, rows, refs, unused, save, store, storage } = await setup();
  const id = await unused();
  // The contents cannot be removed right now, so the row stays on its way out.
  storage.failNext = { on: "delete", error: new Error("no answer") };
  const { error } = await race(ctx, (ctx) => store.cleanUp(ctx), save(id));
  expect(error).toBeUndefined();
  expect(await rows()).toMatchObject([{ id, status: "deleting" }]);
  expect(await refs()).toEqual([]);
  expect((await getTask(ctx, task.id))?.files).toEqual([]);
  expect(await store.cleanUp(ctx)).toBe(1);
});

it("gives a file its use when the text is saved while the upload finishes", async () => {
  const { ctx, task, rows, arriving, save } = await setup();
  const upload = await arriving();
  const held = await hold(ctx, save(upload.id));
  upload.go();
  await untilWaiting(ctx, held.pid);
  await held.commit();
  expect((await upload.outcome).error).toBeUndefined();
  expect(await rows()).toMatchObject([{ status: "ready", deleteAfter: null }]);
  expect((await getTask(ctx, task.id))?.files).toHaveLength(1);
});

it("gives a file its use when the upload finishes while the text is saved", async () => {
  const { ctx, board, rows, refs, arriving } = await setup();
  const upload = await arriving({ attach: true });
  // The last step of the upload has the file by now, and stops at the history until this is over.
  const history = await hold(ctx, (ctx) => testDb(ctx).execute(sql`lock table task_activity in share mode`));
  upload.go();
  await untilWaiting(ctx, history.pid);
  const saving = settle(createTask(ctx, { boardId: board.id, notes: fileLinkOf(upload.id) }));
  await vi.waitFor(async () => {
    const { rows } = await testDb(ctx).execute(
      sql`select 1 from pg_stat_activity where application_name = 'first' and cardinality(pg_blocking_pids(pid)) > 0`,
    );
    expect(rows).toHaveLength(1);
  });
  await history.commit();
  expect((await upload.outcome).error).toBeUndefined();
  expect((await saving).error).toBeUndefined();
  expect(await rows()).toMatchObject([{ status: "ready", deleteAfter: null }]);
  expect((await refs()).map((ref) => ref.place).sort()).toEqual(["notes", "task"]);
});

it("leaves no use of an upload that fails while a text is saved with it", async () => {
  const { ctx, task, rows, refs, arriving, save, storage } = await setup();
  const cancel = new AbortController();
  const upload = await arriving({ signal: cancel.signal });
  const held = await hold(ctx, save(upload.id));
  cancel.abort(new Error("cancelled"));
  await untilWaiting(ctx, held.pid);
  await held.commit();
  expect((await upload.outcome).error).toMatchObject({ message: "cancelled" });
  // Without its reference gone the row could never be removed.
  expect([await rows(), await refs(), storage.files.size]).toEqual([[], [], 0]);
  expect((await getTask(ctx, task.id))?.files).toEqual([]);
});

it("counts from now when the link is taken out while the upload finishes", async () => {
  const { ctx, task, rows, refs, arriving, save } = await setup();
  const upload = await arriving();
  await save(upload.id)(ctx);
  const held = await hold(ctx, save(null));
  upload.go();
  expect((await upload.outcome).error).toBeUndefined();
  await held.commit();
  expect(await refs()).toEqual([]);
  expect((await getTask(ctx, task.id))?.files).toEqual([]);
  // The upload still saw the use, so the clean-up is what starts the week.
  const { store } = createTestFiles();
  await store.cleanUp(ctx);
  expect((await rows())[0]?.deleteAfter).not.toBeNull();
});

it("lets only one of two uploads have the last room", async () => {
  const { ctx, task, upload, rows } = await setup({ workspaceBytes: 12 });
  const send = (ctx: Ctx) => upload(ctx, task.id, { text: "12345678" });
  expect((await race(ctx, send, send)).error).toMatchObject({ code: "too_large" });
  // Nobody knew how large these would be, so they are measured once they are here.
  await testDb(ctx).execute(sql`truncate file_refs, files`);
  const unknown = (ctx: Ctx) => upload(ctx, task.id, { text: "12345678", size: null });
  const held = await hold(ctx, unknown);
  const late = settle(unknown(waiterOf(ctx)));
  await untilWaiting(ctx, held.pid);
  await held.commit();
  expect((await late).error).toMatchObject({ code: "too_large" });
  expect(await rows()).toHaveLength(1);
});

it("makes one file of two uploads with the same key", async () => {
  const { ctx, task, upload, rows } = await setup();
  const send = (ctx: Ctx) => upload(ctx, task.id, { key: "same" });
  const { value, error } = await race(ctx, send, send);
  expect(error).toBeUndefined();
  expect(await rows()).toMatchObject([{ id: (value as Awaited<ReturnType<typeof send>>).file.id }]);
});

it("lets the upload win that got its key last, not the one that was asked for last", async () => {
  const { ctx, task, upload, rows, arriving } = await setup();
  // The first one is held up before it gets to its key.
  const early = await hold(ctx, (ctx) => lockTask(ctx, task.id));
  let begin = () => {};
  const mayBegin = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const db = testDb(ctx);
  const transaction = db.transaction.bind(db);
  const slow = vi.spyOn(db, "transaction").mockImplementationOnce(async (...args) => {
    await mayBegin;
    return await transaction(...args);
  });
  await early.commit();
  const first = settle(
    upload(ctx, task.id, { key: "same", size: 4, text: "abcd", attach: false, name: "notes.txt" }),
  );
  await vi.waitFor(() => expect(slow).toHaveBeenCalled());
  const second = await arriving({ key: "same" });
  begin();
  // It ends the other one at once, before that has sent everything for nothing.
  expect((await second.outcome).error).toMatchObject({ code: "conflict" });
  expect((await first).error).toBeUndefined();
  await vi.waitFor(async () => expect(await rows()).toHaveLength(1));
  slow.mockRestore();
});

it("takes the room before the file when an upload replaces another", async () => {
  const { ctx, task, upload, arriving } = await setup({ workspaceBytes: 100 });
  const first = await arriving({ key: "same" });
  // Somebody else has the room and wants the file next: against each other they would block for ever.
  const held = await hold(ctx, async (ctx) => {
    await upload(ctx, task.id, { attach: false });
  });
  const again = settle(upload(waiterOf(ctx), task.id, { key: "same", size: 4, text: "abcd", attach: false }));
  await untilWaiting(ctx, held.pid);
  const free = await tx(ctx, async (ctx) =>
    ctx.ws.select({ id: F.id }).from(F).where(eq(F.id, first.id)).for("update", { skipLocked: true }),
  );
  await held.commit();
  expect(free).toEqual([{ id: first.id }]);
  expect((await again).error).toBeUndefined();
  first.go();
  await first.outcome;
});
