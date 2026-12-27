import { closeDb, openDb } from "@taskboard/database";
import { describe, expect, it } from "vitest";
import { createTestCtx, emitChange } from "./ctx";
import { startMentionIndexing } from "./services/mentions";

describe("onError", () => {
  it("sends listener failures to onError instead of console.error", () => {
    const errors: { message: string; err: unknown }[] = [];
    const boom = new Error("listener boom");
    const ctx = createTestCtx({
      onChange: () => {
        throw boom;
      },
      onError: (message, err) => errors.push({ message, err }),
    });

    emitChange(ctx, { entity: "task", id: "t1", boardId: null, action: "update" });

    expect(errors).toEqual([{ message: "[onChange] listener failed", err: boom }]);
  });

  it("sends background mention index failures to startMentionIndexing's onError", async () => {
    const errors: { message: string; err: unknown }[] = [];
    const db = openDb(":memory:");
    closeDb(db);

    await startMentionIndexing(db, {
      onError: (message, err) => errors.push({ message, err }),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toBe("[mentions] existing text index failed");
    expect(errors[0]?.err).toBeInstanceOf(Error);
  });
});
