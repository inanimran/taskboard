import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { createTestDb, type TestDb } from "@taskboard/database/testing";
import { afterEach, describe, expect, it } from "vitest";
import {
  bootstrapUser,
  getUser,
  listUsers,
  resolveScryptCost,
  setUserCredentials,
  verifyLogin,
} from "./users";

const TEST_COST = 2 ** 10;

const opened: TestDb[] = [];

afterEach(async () => {
  for (const testDb of opened.splice(0)) await testDb.cleanup();
});

async function newDb(): Promise<Db> {
  const testDb = await createTestDb();
  opened.push(testDb);
  return testDb.db;
}

describe("users", () => {
  it("bootstraps the single account only once and stores a scrypt hash", async () => {
    const db = await newDb();

    expect(
      await bootstrapUser(db, { username: "alex", password: "first-password" }, { cost: TEST_COST }),
    ).toMatchObject({ username: "alex" });
    expect(
      await bootstrapUser(db, { username: "other", password: "second-password" }, { cost: TEST_COST }),
    ).toBeNull();

    const rows = await db.select().from(schema.users);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.username).toBe("alex");
    expect(rows[0]?.passwordHash).not.toContain("first-password");
    expect(rows[0]?.passwordHash.startsWith(`scrypt$${TEST_COST}$8$1$`)).toBe(true);
  });

  it("logs in with the right password and rejects the wrong one", async () => {
    const db = await newDb();
    await bootstrapUser(db, { username: "Alex", password: "correct horse" }, { cost: TEST_COST });

    expect(await verifyLogin(db, "alex", "wrong password", { cost: TEST_COST })).toBeNull();
    expect(await verifyLogin(db, "nobody", "correct horse", { cost: TEST_COST })).toBeNull();

    const user = await verifyLogin(db, "alex", "correct horse", { cost: TEST_COST });
    expect(user).toMatchObject({ username: "alex" });
    expect(user).not.toHaveProperty("displayName");
    expect(user).not.toHaveProperty("passwordHash");
    expect(await getUser(db, user?.id ?? "missing")).toEqual(user);
    expect(await getUser(db, "missing")).toBeNull();
  });

  it("creates only one account when two bootstraps run in parallel", async () => {
    const db = await newDb();
    const results = await Promise.all([
      bootstrapUser(db, { username: "alex", password: "first-password" }, { cost: TEST_COST }),
      bootstrapUser(db, { username: "other", password: "second-password" }, { cost: TEST_COST }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(schema.users)).toHaveLength(1);
  });

  it("applies the username rule to new names while existing long names still sign in", async () => {
    const db = await newDb();
    await bootstrapUser(db, { username: "Alex", password: "correct horse" }, { cost: TEST_COST });

    const user = await verifyLogin(db, "alex", "correct horse", { cost: TEST_COST });
    if (!user) throw new Error("login should verify");
    const renamed = await setUserCredentials(db, user.id, { username: "  NewName  " }, { cost: TEST_COST });
    expect(renamed.username).toBe("newname");

    for (const bad of ["alex smith", "a".repeat(51), "bad\u0000name", "token:name", "system", "SYSTEM"]) {
      await expect(setUserCredentials(db, user.id, { username: bad }, { cost: TEST_COST })).rejects.toThrow();
    }
    await expect(
      bootstrapUser(await newDb(), { username: "bad name", password: "correct horse" }),
    ).rejects.toThrow();
    await expect(
      bootstrapUser(await newDb(), { username: "system", password: "correct horse" }),
    ).rejects.toThrow();

    const longName = "x".repeat(60);
    await db.update(schema.users).set({ username: longName });
    expect(await verifyLogin(db, longName, "correct horse", { cost: TEST_COST })).toMatchObject({
      username: longName,
    });
  });

  it("updates only the given account and lists accounts oldest first", async () => {
    const db = await newDb();
    const first = await bootstrapUser(
      db,
      { username: "alex", password: "correct horse" },
      { cost: TEST_COST },
    );
    if (!first) throw new Error("bootstrap should create an account");
    await db.insert(schema.users).values({
      id: "second-user",
      username: "blair",
      passwordHash: "unused",
    });
    expect((await listUsers(db)).map((user) => user.username)).toEqual(["alex", "blair"]);

    await expect(
      setUserCredentials(db, "second-user", { username: "ALEX" }, { cost: TEST_COST }),
    ).rejects.toMatchObject({ code: "conflict", message: "That username is already taken" });

    const renamed = await setUserCredentials(db, "second-user", { username: "casey" }, { cost: TEST_COST });
    expect(renamed.username).toBe("casey");
    expect((await getUser(db, first.id))?.username).toBe("alex");
    expect((await getUser(db, "second-user"))?.username).toBe("casey");
  });

  it("validates scrypt cost with one shared rule", () => {
    expect(resolveScryptCost(2 ** 10)).toBe(2 ** 10);
    expect(resolveScryptCost(2 ** 15)).toBe(2 ** 15);
    for (const bad of [0, 1023, 1000, 2 ** 21, 1.5, Number.NaN]) {
      expect(() => resolveScryptCost(bad)).toThrow(/power of two from 1024 to 1048576/);
    }
  });
});
