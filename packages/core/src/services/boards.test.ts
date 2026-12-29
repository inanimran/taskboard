import { describe, expect, it } from "vitest";
import {
  archiveBoard,
  type ChangeEvent,
  createBoard,
  deleteBoard,
  getDefaultBoardId,
  listActivity,
  listBoards,
  reorderBoards,
  restoreBatch,
  restoreBoard,
  ServiceError,
  setDefaultBoard,
  updateBoard,
} from "../index";
import { createTestCtx, testDb } from "../testing";

async function expectError(fn: () => Promise<unknown>, code: string): Promise<ServiceError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return error as ServiceError;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("board ordering", () => {
  it("shows starred boards first and each group in the shared order", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });

    await updateBoard(ctx, gamma.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    await updateBoard(ctx, beta.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([beta.id, gamma.id, alpha.id]);

    // Shared positions did not change when starring.
    const positions = new Map((await listBoards(ctx)).map((board) => [board.id, board.position]));
    expect(positions.get(alpha.id)).toBeLessThan(positions.get(beta.id) as number);
    expect(positions.get(beta.id)).toBeLessThan(positions.get(gamma.id) as number);
  });

  it("reorders the shared order for everybody, with each person's starred group first", async () => {
    const alex = await createTestCtx({ actor: "alex" });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair" });
    const alpha = await createBoard(alex, { name: "Alpha" });
    const beta = await createBoard(alex, { name: "Beta" });
    const gamma = await createBoard(alex, { name: "Gamma" });
    await updateBoard(alex, gamma.id, { starred: true });
    await updateBoard(blair, beta.id, { starred: true });

    expect((await listBoards(alex)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
    expect((await listBoards(blair)).map((board) => board.id)).toEqual([beta.id, alpha.id, gamma.id]);

    await reorderBoards(alex, [gamma.id, beta.id, alpha.id]);
    expect((await listBoards(alex)).map((board) => board.id)).toEqual([gamma.id, beta.id, alpha.id]);
    expect((await listBoards(blair)).map((board) => board.id)).toEqual([beta.id, gamma.id, alpha.id]);
  });

  it("keeps a board's shared place when unstarred and does not move other people's boards", async () => {
    const alex = await createTestCtx({ actor: "alex" });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair" });
    const alpha = await createBoard(alex, { name: "Alpha" });
    const beta = await createBoard(alex, { name: "Beta" });
    const gamma = await createBoard(alex, { name: "Gamma" });
    await updateBoard(alex, gamma.id, { starred: true });
    await updateBoard(alex, beta.id, { starred: true });

    expect((await listBoards(alex)).map((board) => board.id)).toEqual([beta.id, gamma.id, alpha.id]);
    expect((await listBoards(blair)).map((board) => board.id)).toEqual([alpha.id, beta.id, gamma.id]);

    const unstarred = await updateBoard(alex, gamma.id, { starred: false });
    expect(unstarred.starred).toBe(false);
    expect((await listBoards(alex)).map((board) => board.id)).toEqual([beta.id, alpha.id, gamma.id]);
    expect((await listBoards(blair)).map((board) => board.id)).toEqual([alpha.id, beta.id, gamma.id]);
  });

  it("lets a starred board move anywhere in the shared order", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await updateBoard(ctx, gamma.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    await reorderBoards(ctx, [gamma.id, beta.id, alpha.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, beta.id, alpha.id]);

    // A starred board moves below an unstarred one in the shared order too.
    await reorderBoards(ctx, [beta.id, alpha.id, gamma.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, beta.id, alpha.id]);
  });

  it("only sets the star on an archived board without changing active boards", async () => {
    const ctx = await createTestCtx();
    await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    await createBoard(ctx, { name: "Gamma" });
    const archived = await archiveBoard(ctx, beta.id, true);
    const before = (await listBoards(ctx)).map(({ id, position }) => ({ id, position }));

    const updated = await updateBoard(ctx, archived.id, { starred: true });

    expect(updated.starred).toBe(true);
    expect((await listBoards(ctx)).map(({ id, position }) => ({ id, position }))).toEqual(before);
  });

  it("does not require archived boards and leaves their position untouched", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    const archived = await archiveBoard(ctx, beta.id, true);

    await reorderBoards(ctx, [gamma.id, alpha.id]);

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id]);
    const after = (await listBoards(ctx, { includeArchived: true })).find(
      (board) => board.id === archived.id,
    );
    expect(after?.archivedAt).toBe(archived.archivedAt);
    expect(after?.position).toBe(archived.position);
  });

  it("does not require a trashed board and rejects its id", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await deleteBoard(ctx, beta.id);

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, gamma.id]);

    await reorderBoards(ctx, [gamma.id, alpha.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id]);

    const trashed = await expectError(
      async () => await reorderBoards(ctx, [gamma.id, beta.id, alpha.id]),
      "invalid",
    );
    expect(trashed.message).toContain("every active board");
  });

  it("requires every active board exactly once and rejects unknown or archived ids", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const archived = await createBoard(ctx, { name: "Archived" });
    await archiveBoard(ctx, archived.id, true);

    const missing = await expectError(async () => await reorderBoards(ctx, [alpha.id]), "invalid");
    expect(missing.message).toContain("every active board");
    await expectError(async () => await reorderBoards(ctx, [alpha.id, "missing"]), "invalid");
    await expectError(async () => await reorderBoards(ctx, [alpha.id, beta.id, archived.id]), "invalid");
    await expectError(async () => await reorderBoards(ctx, [alpha.id, alpha.id]), "invalid");
    await expectError(async () => await reorderBoards(ctx, [alpha.id, beta.id, beta.id]), "invalid");
  });

  it("puts an unarchived or restored board at the end of the shared order", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await archiveBoard(ctx, beta.id, true);
    await reorderBoards(ctx, [alpha.id, gamma.id]);
    await archiveBoard(ctx, beta.id, false);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);

    await deleteBoard(ctx, beta.id);
    await reorderBoards(ctx, [gamma.id, alpha.id]);
    await restoreBatch(ctx, `board:${beta.id}`);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("does not touch any board's updatedAt when starring", async () => {
    let now = new Date("2026-12-24T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    now = new Date(now.getTime() + 60_000);

    await updateBoard(ctx, beta.id, { starred: true });

    const byId = new Map((await listBoards(ctx)).map((board) => [board.id, board]));
    expect(byId.get(alpha.id)?.updatedAt).toBe(alpha.updatedAt);
    expect(byId.get(beta.id)?.updatedAt).toBe(beta.updatedAt);
    expect(byId.get(gamma.id)?.updatedAt).toBe(gamma.updatedAt);
  });
});

describe("default boards", () => {
  it("falls back to the first active board, and a default board can be archived and deleted", async () => {
    const alex = await createTestCtx({ actor: "alex" });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair" });
    const alpha = await createBoard(alex, { name: "Alpha" });
    const beta = await createBoard(alex, { name: "Beta" });
    expect(alpha.isDefault).toBe(true);
    expect(await getDefaultBoardId(alex)).toBe(alpha.id);
    expect((await setDefaultBoard(alex, beta.id)).isDefault).toBe(true);
    expect(await getDefaultBoardId(alex)).toBe(beta.id);
    expect(await getDefaultBoardId(blair)).toBe(alpha.id);
    expect((await listBoards(blair)).find((board) => board.id === alpha.id)?.isDefault).toBe(true);

    const archived = await archiveBoard(alex, beta.id, true);
    expect(archived.isDefault).toBe(false);
    expect(await getDefaultBoardId(alex)).toBe(alpha.id);
    expect((await listBoards(alex)).find((board) => board.id === alpha.id)?.isDefault).toBe(true);

    await archiveBoard(alex, beta.id, false);
    expect(await getDefaultBoardId(alex)).toBe(beta.id);
    expect(await deleteBoard(alex, beta.id)).toBe(true);
    expect(await getDefaultBoardId(alex)).toBe(alpha.id);
    await restoreBoard(alex, beta.id);
    expect(await getDefaultBoardId(alex)).toBe(beta.id);

    const refused = await archiveBoard(alex, beta.id, true);
    // Explicitly refusing a default board is gone; unarchive restores it as the stored default.
    expect(refused.isDefault).toBe(false);
  });

  it("refuses making an archived board the default", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    await archiveBoard(ctx, beta.id, true);
    const refused = await expectError(async () => await setDefaultBoard(ctx, beta.id), "invalid");
    expect(refused.message).toContain("archived");
    expect((await listBoards(ctx)).filter((board) => board.isDefault).map((board) => board.id)).toEqual([
      alpha.id,
    ]);
  });

  it("refuses starring and setting the default board for an API key", async () => {
    const owner = await createTestCtx({ role: "owner" });
    const key = { ...owner, actor: "token:agent", role: null };
    const alpha = await createBoard(owner, { name: "Alpha" });
    const beta = await createBoard(owner, { name: "Beta" });

    await expectError(async () => await updateBoard(key, beta.id, { starred: true }), "forbidden");
    await expectError(async () => await setDefaultBoard(key, beta.id), "forbidden");
    expect((await listBoards(key)).find((board) => board.id === beta.id)?.starred).toBe(false);
    expect(await getDefaultBoardId(key)).toBe(alpha.id);
    // Reading still works, and an agent may change shared board fields.
    const renamed = await updateBoard(key, beta.id, { name: "Renamed" });
    expect(renamed.name).toBe("Renamed");
  });

  it("can delete a board that is the default", async () => {
    const ctx = await createTestCtx();
    const keep = await createBoard(ctx, { name: "Keep" });
    expect(keep.isDefault).toBe(true);
    expect(await deleteBoard(ctx, keep.id)).toBe(true);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([]);
  });
});

describe("board events and activity", () => {
  it("sends starring and default changes only to that person and logs no activity for them", async () => {
    const events: ChangeEvent[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    events.length = 0;

    const activityBefore = await listActivity(ctx, { boardId: beta.id, limit: 50 });
    await updateBoard(ctx, beta.id, { starred: true });
    expect(events).toContainEqual({
      entity: "board",
      id: beta.id,
      boardId: beta.id,
      action: "starred",
      audience: { userIds: [ctx.userId as string], sessionsOnly: true },
    });
    expect((await listActivity(ctx, { boardId: beta.id, limit: 50 })).map((entry) => entry.id)).toEqual(
      activityBefore.map((entry) => entry.id),
    );

    events.length = 0;
    await setDefaultBoard(ctx, beta.id);
    expect(events).toContainEqual({
      entity: "board",
      id: beta.id,
      boardId: beta.id,
      action: "default",
      audience: { userIds: [ctx.userId as string], sessionsOnly: true },
    });
    expect((await listActivity(ctx, { boardId: beta.id, limit: 50 })).map((entry) => entry.id)).toEqual(
      activityBefore.map((entry) => entry.id),
    );

    events.length = 0;
    await updateBoard(ctx, beta.id, { name: "Renamed" });
    expect(events).toContainEqual({
      entity: "board",
      id: beta.id,
      boardId: beta.id,
      action: "updated",
    });
    expect(events.find((event) => event.entity === "board")?.audience).toBeUndefined();
    const activity = (await listActivity(ctx, { boardId: beta.id, limit: 5 }))[0];
    expect(activity?.action).toBe("board.updated");
    expect(activity?.details).toEqual({ changes: { name: { from: "Beta", to: "Renamed" } } });
    expect(alpha.isDefault).toBe(true);
  });
});
