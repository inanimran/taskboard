import { describe, expect, it } from "vitest";
import {
  archiveBoard,
  type ChangeEvent,
  createBoard,
  createTestCtx,
  deleteBoard,
  listActivity,
  listBoards,
  reorderBoards,
  restoreBatch,
  restoreBoard,
  ServiceError,
  updateBoard,
} from "../index";

function expectError(fn: () => unknown, code: string): ServiceError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return error as ServiceError;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("board ordering", () => {
  it("reorders active boards and lets a starred board move anywhere", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    updateBoard(ctx, gamma.id, { starred: true });
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    reorderBoards(ctx, [gamma.id, beta.id, alpha.id]);
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, beta.id, alpha.id]);

    // A starred board moves below an unstarred one and stays there.
    reorderBoards(ctx, [beta.id, alpha.id, gamma.id]);
    expect(listBoards(ctx).map((board) => board.id)).toEqual([beta.id, alpha.id, gamma.id]);
  });

  it("moves a newly starred board to the top when none is starred", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });

    updateBoard(ctx, gamma.id, { starred: true });

    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("moves a newly starred board after the last starred board", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    const delta = createBoard(ctx, { name: "Delta" });
    updateBoard(ctx, gamma.id, { starred: true });

    updateBoard(ctx, delta.id, { starred: true });
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, delta.id, alpha.id, beta.id]);

    updateBoard(ctx, beta.id, { starred: true });
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, delta.id, beta.id, alpha.id]);
  });

  it("keeps a board's place when unstarred", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    updateBoard(ctx, gamma.id, { starred: true });
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    const unstarred = updateBoard(ctx, gamma.id, { starred: false });

    expect(unstarred.starred).toBe(false);
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("keeps the place of a board that is already starred", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    updateBoard(ctx, beta.id, { starred: true });
    reorderBoards(ctx, [alpha.id, beta.id, gamma.id]);

    updateBoard(ctx, beta.id, { starred: true });

    expect(listBoards(ctx).map((board) => board.id)).toEqual([alpha.id, beta.id, gamma.id]);
  });

  it("only sets the star on an archived board without changing active boards", () => {
    const ctx = createTestCtx();
    createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    createBoard(ctx, { name: "Gamma" });
    const archived = archiveBoard(ctx, beta.id, true);
    const before = listBoards(ctx).map(({ id, position }) => ({ id, position }));

    const updated = updateBoard(ctx, archived.id, { starred: true });

    expect(updated.starred).toBe(true);
    expect(listBoards(ctx).map(({ id, position }) => ({ id, position }))).toEqual(before);
  });

  it("lets a moved board be reordered anywhere afterwards", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    updateBoard(ctx, gamma.id, { starred: true });
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);

    reorderBoards(ctx, [alpha.id, gamma.id, beta.id]);
    expect(listBoards(ctx).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);

    reorderBoards(ctx, [alpha.id, beta.id, gamma.id]);
    expect(listBoards(ctx).map((board) => board.id)).toEqual([alpha.id, beta.id, gamma.id]);
  });

  it("does not require archived boards and leaves their position untouched", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    const archived = archiveBoard(ctx, beta.id, true);

    reorderBoards(ctx, [gamma.id, alpha.id]);

    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id]);
    const after = listBoards(ctx, { includeArchived: true }).find((board) => board.id === archived.id);
    expect(after?.archivedAt).toBe(archived.archivedAt);
    expect(after?.position).toBe(archived.position);
  });

  it("does not require a trashed board and rejects its id", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    deleteBoard(ctx, beta.id);

    expect(listBoards(ctx).map((board) => board.id)).toEqual([alpha.id, gamma.id]);

    reorderBoards(ctx, [gamma.id, alpha.id]);
    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id]);

    const trashed = expectError(() => reorderBoards(ctx, [gamma.id, beta.id, alpha.id]), "invalid");
    expect(trashed.message).toContain("every active board");
  });

  it("requires every active board exactly once and rejects unknown or archived ids", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const archived = createBoard(ctx, { name: "Archived" });
    archiveBoard(ctx, archived.id, true);

    const missing = expectError(() => reorderBoards(ctx, [alpha.id]), "invalid");
    expect(missing.message).toContain("every active board");
    expectError(() => reorderBoards(ctx, [alpha.id, "missing"]), "invalid");
    expectError(() => reorderBoards(ctx, [alpha.id, beta.id, archived.id]), "invalid");
    expectError(() => reorderBoards(ctx, [alpha.id, alpha.id]), "invalid");
    expectError(() => reorderBoards(ctx, [alpha.id, beta.id, beta.id]), "invalid");
  });

  it("emits a board updated event and logs only the star when starring", () => {
    const events: ChangeEvent[] = [];
    const ctx = createTestCtx({ onChange: (event) => events.push(event) });
    createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    events.length = 0;

    updateBoard(ctx, beta.id, { starred: true });

    expect(events).toContainEqual({
      entity: "board",
      id: beta.id,
      boardId: beta.id,
      action: "updated",
    });
    const activity = listActivity(ctx, { boardId: beta.id, limit: 5 })[0];
    expect(activity?.action).toBe("board.updated");
    expect(activity?.details).toEqual({ changes: { starred: { from: false, to: true } } });
  });

  it("puts an unarchived board at the end of the list", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    archiveBoard(ctx, beta.id, true);
    reorderBoards(ctx, [alpha.id, gamma.id]);

    archiveBoard(ctx, beta.id, false);

    expect(listBoards(ctx).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);
  });

  it("puts a restored board at the end of the list", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    deleteBoard(ctx, beta.id);

    restoreBoard(ctx, beta.id);

    expect(listBoards(ctx).map((board) => board.id)).toEqual([alpha.id, gamma.id, beta.id]);
  });

  it("puts a board restored from trash at the end of the list", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    deleteBoard(ctx, beta.id);
    reorderBoards(ctx, [gamma.id, alpha.id]);

    restoreBatch(ctx, `board:${beta.id}`);

    expect(listBoards(ctx).map((board) => board.id)).toEqual([gamma.id, alpha.id, beta.id]);
  });

  it("does not bump updatedAt for boards whose position stayed the same", () => {
    let now = new Date("2026-12-24T10:00:00.000Z");
    const ctx = createTestCtx({ now: () => now });
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const gamma = createBoard(ctx, { name: "Gamma" });
    now = new Date(now.getTime() + 60_000);

    updateBoard(ctx, beta.id, { starred: true });

    const byId = new Map(listBoards(ctx).map((board) => [board.id, board]));
    expect(byId.get(gamma.id)?.updatedAt).toBe(gamma.updatedAt);
    expect(byId.get(alpha.id)?.updatedAt).toBe(now.toISOString());
    expect(byId.get(beta.id)?.updatedAt).toBe(now.toISOString());
  });
});
