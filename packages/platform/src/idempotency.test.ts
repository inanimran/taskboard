import type { Db } from "@taskboard/database";
import { serverIdempotencyKeys } from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { expect, it } from "vitest";
import { onceOnServer, purgeServerIdempotencyKeys } from "./idempotency";

const T0 = new Date("2026-01-02T03:04:05.000Z");

/** A create that counts how often it really ran. */
function maker(db: Db) {
  const made: string[] = [];
  const run = (key: string | undefined, opts: { userId?: string; request?: unknown; gone?: boolean } = {}) =>
    onceOnServer(
      db,
      {
        userId: opts.userId ?? "alex",
        key,
        kind: "account",
        request: opts.request ?? { name: "a" },
        now: T0,
      },
      async () => {
        made.push(`id-${made.length + 1}`);
        return { id: made.at(-1) as string };
      },
      async (_db, id) => (opts.gone ? null : { id }),
    );
  return { made, run };
}

it("runs a create once per person and key, also when both come at once", async () => {
  const { db } = await useTestDb();
  const { made, run } = maker(db);
  const both = await Promise.all([run("k"), run("k")]);
  expect(both).toEqual([{ id: "id-1" }, { id: "id-1" }]);
  expect(await run("k")).toEqual({ id: "id-1" });
  await run("k", { userId: "blair" });
  await run(undefined);
  await run(undefined);
  expect(made).toHaveLength(4);
});

it("refuses the key for another request and for a result that is gone", async () => {
  const { db } = await useTestDb();
  const { made, run } = maker(db);
  await run("k");
  await expect(run("k", { request: { name: "b" } })).rejects.toMatchObject({ code: "idempotency_conflict" });
  await expect(run("k", { gone: true })).rejects.toMatchObject({ code: "idempotency_gone" });
  expect(made).toHaveLength(1);
});

it("keeps no key of a create that failed, and forgets keys after a week", async () => {
  const { db } = await useTestDb();
  const { run } = maker(db);
  const failing = onceOnServer(
    db,
    { userId: "alex", key: "k", kind: "account", request: {}, now: T0 },
    async () => {
      throw new Error("no");
    },
    async () => null,
  );
  await expect(failing).rejects.toThrow("no");
  await run("k");
  const days = (n: number) => new Date(T0.getTime() + n * 86_400_000);
  expect(await purgeServerIdempotencyKeys(db, days(6))).toBe(0);
  expect(await purgeServerIdempotencyKeys(db, days(8))).toBe(1);
  expect(await db.select().from(serverIdempotencyKeys)).toEqual([]);
});
