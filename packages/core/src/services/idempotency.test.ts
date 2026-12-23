import { expect, it } from "vitest";
import { createBoard, createTask, createTestCtx, getTask, purgeTrash, withIdempotency } from "../index";

it("forgets idempotency keys after a week with the daily clean-up and keeps newer ones", () => {
  let now = new Date("2026-12-01T00:00:00.000Z");
  const ctx = createTestCtx({ now: () => now });
  const board = createBoard(ctx, { name: "Keys" });
  const create = (key: string) =>
    withIdempotency(
      ctx,
      { key, kind: "task", request: { title: key } },
      () => createTask(ctx, { boardId: board.id, title: key }),
      (id) => getTask(ctx, id),
    ).id;

  const old = create("old");
  now = new Date("2026-12-02T00:00:00.000Z");
  const newer = create("newer");
  now = new Date("2026-12-08T12:00:00.000Z");
  expect(create("old")).toBe(old);

  purgeTrash(ctx);
  expect(create("newer")).toBe(newer);
  expect(create("old")).not.toBe(old);
});
