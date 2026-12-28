import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { platformTransaction } from "./transaction";

const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

describe("platform transactions", () => {
  it("sets the same lock timeout as core writes", async () => {
    const testDb = await createTestDb();
    opened.push(testDb);
    const result = await platformTransaction(testDb.db, (tx) => tx.execute(sql`show lock_timeout`));
    expect(result.rows).toEqual([{ lock_timeout: "8s" }]);
  });
});
