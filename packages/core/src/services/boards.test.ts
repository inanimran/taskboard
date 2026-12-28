import { describe, expect, it } from "vitest";
import {
  archiveBoard,
  type ChangeEvent,
  createBoard,
  deleteBoard,
  listActivity,
  listBoards,
  reorderBoards,
  restoreBatch,
  restoreBoard,
  ServiceError,
  setDefaultBoard,
  updateBoard,
} from "../index";
import { createTestCtx } from "../testing";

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
  it("reorders active boards and lets a starred board move anywhere", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await updateBoard(ctx, gamma.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    await reorderBoards(ctx, [gamma.id, beta.id, alpha.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, beta.id, alpha.id]);

    // A starred board moves below an unstarred one and stays there.
    await reorderBoards(ctx, [beta.id, alpha.id, gamma.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([beta.id, alpha.id, gamma.id]);
  });

  it("moves a newly starred board to the top when none is starred", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });

    await updateBoard(ctx, gamma.id, { starred: true });

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("moves a newly starred board after the last starred board", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    const delta = await createBoard(ctx, { name: "Delta" });
    await updateBoard(ctx, gamma.id, { starred: true });

    await updateBoard(ctx, delta.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, delta.id, alpha.id, beta.id]);

    await updateBoard(ctx, beta.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, delta.id, beta.id, alpha.id]);
  });

  it("keeps a board's place when unstarred", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await updateBoard(ctx, gamma.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    const unstarred = await updateBoard(ctx, gamma.id, { starred: false });

    expect(unstarred.starred).toBe(false);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("keeps the place of a board that is already starred", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await updateBoard(ctx, beta.id, { starred: true });
    await reorderBoards(ctx, [alpha.id, beta.id, gamma.id]);

    await updateBoard(ctx, beta.id, { starred: true });

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, beta.id, gamma.id]);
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

  it("lets a moved board be reordered anywhere afterwards", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await updateBoard(ctx, gamma.id, { starred: true });
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    await reorderBoards(ctx, [alpha.id, gamma.id, beta.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);

    await reorderBoards(ctx, [alpha.id, beta.id, gamma.id]);
    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, beta.id, gamma.id]);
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

  it("refuses to make an archived board the default while keeping creation and archive rules", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    expect(alpha.isDefault).toBe(true);
    const beta = await createBoard(ctx, { name: "Beta" });
    const archived = await archiveBoard(ctx, beta.id, true);

    const refused = await expectError(async () => await setDefaultBoard(ctx, archived.id), "invalid");
    expect(refused.message).toContain("archived");
    expect((await listBoards(ctx)).filter((board) => board.isDefault).map((board) => board.id)).toEqual([
      alpha.id,
    ]);

    const defaultArchive = await expectError(async () => await archiveBoard(ctx, alpha.id, true), "invalid");
    expect(defaultArchive.message).toContain("default board");

    const gamma = await createBoard(ctx, { name: "Gamma" });
    expect((await setDefaultBoard(ctx, gamma.id)).isDefault).toBe(true);
  });

  it("emits a board updated event and logs only the star when starring", async () => {
    const events: ChangeEvent[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    events.length = 0;

    await updateBoard(ctx, beta.id, { starred: true });

    expect(events).toContainEqual({
      entity: "board",
      id: beta.id,
      boardId: beta.id,
      action: "updated",
    });
    const activity = (await listActivity(ctx, { boardId: beta.id, limit: 5 }))[0];
    expect(activity?.action).toBe("board.updated");
    expect(activity?.details).toEqual({ changes: { starred: { from: false, to: true } } });
  });

  it("puts an unarchived board at the end of the list", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await archiveBoard(ctx, beta.id, true);
    await reorderBoards(ctx, [alpha.id, gamma.id]);

    await archiveBoard(ctx, beta.id, false);

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);
  });

  it("puts a restored board at the end of the list", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await deleteBoard(ctx, beta.id);

    await restoreBoard(ctx, beta.id);

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);
  });

  it("puts a board restored from trash at the end of the list", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    await deleteBoard(ctx, beta.id);
    await reorderBoards(ctx, [gamma.id, alpha.id]);

    await restoreBatch(ctx, `board:${beta.id}`);

    expect((await listBoards(ctx)).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("does not bump updatedAt for boards whose position stayed the same", async () => {
    let now = new Date("2026-12-24T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const gamma = await createBoard(ctx, { name: "Gamma" });
    now = new Date(now.getTime() + 60_000);

    await updateBoard(ctx, beta.id, { starred: true });

    const byId = new Map((await listBoards(ctx)).map((board) => [board.id, board]));
    expect(byId.get(gamma.id)?.updatedAt).toBe(gamma.updatedAt);
    expect(byId.get(alpha.id)?.updatedAt).toBe(now.toISOString());
    expect(byId.get(beta.id)?.updatedAt).toBe(now.toISOString());
  });
});
