import { expect, it } from "vitest";
import { createBoard, createTask, getTask, purgeTrash, withIdempotency } from "../index";
import { createTestCtx } from "../testing";

it("forgets idempotency keys after a week with the daily clean-up and keeps newer ones", async () => {
  let now = new Date("2026-12-01T00:00:00.000Z");
  const ctx = await createTestCtx({ now: () => now });
  const board = await createBoard(ctx, { name: "Keys" });
  const create = async (key: string) =>
    (
      await withIdempotency(
        ctx,
        { key, kind: "task", request: { title: key } },
        async (ctx) => await createTask(ctx, { boardId: board.id, title: key }),
        async (ctx, id) => await getTask(ctx, id),
      )
    ).id;

  const old = await create("old");
  now = new Date("2026-12-02T00:00:00.000Z");
  const newer = await create("newer");
  now = new Date("2026-12-08T12:00:00.000Z");
  expect(await create("old")).toBe(old);

  await purgeTrash(ctx);
  expect(await create("newer")).toBe(newer);
  expect(await create("old")).not.toBe(old);
});
