import { openDb } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { describe, expect, it } from "vitest";
import { bootstrapUser, getUser, resolveScryptCost, setUserCredentials, verifyLogin } from "./users";

const TEST_COST = 2 ** 10;

describe("users", () => {
  it("bootstraps the single account only once and stores a scrypt hash", async () => {
    const db = openDb(":memory:");

    expect(
      await bootstrapUser(db, { username: "alex", password: "first-password" }, { cost: TEST_COST }),
    ).toMatchObject({ username: "alex" });
    expect(
      await bootstrapUser(db, { username: "other", password: "second-password" }, { cost: TEST_COST }),
    ).toBeNull();

    const rows = db.select().from(schema.users).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.username).toBe("alex");
    expect(rows[0]?.passwordHash).not.toContain("first-password");
    expect(rows[0]?.passwordHash.startsWith(`scrypt$${TEST_COST}$8$1$`)).toBe(true);
  });

  it("logs in with the right password and rejects the wrong one", async () => {
    const db = openDb(":memory:");
    await bootstrapUser(db, { username: "Alex", password: "correct horse" }, { cost: TEST_COST });

    expect(await verifyLogin(db, "alex", "wrong password", { cost: TEST_COST })).toBeNull();
    expect(await verifyLogin(db, "nobody", "correct horse", { cost: TEST_COST })).toBeNull();

    const user = await verifyLogin(db, "alex", "correct horse", { cost: TEST_COST });
    expect(user).toMatchObject({ username: "alex" });
    expect(user).not.toHaveProperty("displayName");
    expect(user).not.toHaveProperty("passwordHash");
    expect(getUser(db, user?.id ?? "missing")).toEqual(user);
    expect(getUser(db, "missing")).toBeNull();
  });

  it("creates only one account when two bootstraps run in parallel", async () => {
    const db = openDb(":memory:");
    const results = await Promise.all([
      bootstrapUser(db, { username: "alex", password: "first-password" }, { cost: TEST_COST }),
      bootstrapUser(db, { username: "other", password: "second-password" }, { cost: TEST_COST }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(db.select().from(schema.users).all()).toHaveLength(1);
  });

  it("applies the username rule to new names while existing long names still sign in", async () => {
    const db = openDb(":memory:");
    await bootstrapUser(db, { username: "Alex", password: "correct horse" }, { cost: TEST_COST });

    const renamed = await setUserCredentials(db, { username: "  NewName  " }, { cost: TEST_COST });
    expect(renamed.username).toBe("newname");

    for (const bad of ["alex smith", "a".repeat(51), "bad\u0000name", "token:name"]) {
      await expect(setUserCredentials(db, { username: bad }, { cost: TEST_COST })).rejects.toThrow();
    }
    await expect(
      bootstrapUser(openDb(":memory:"), { username: "bad name", password: "correct horse" }),
    ).rejects.toThrow();

    const longName = "x".repeat(60);
    db.update(schema.users).set({ username: longName }).run();
    expect(await verifyLogin(db, longName, "correct horse", { cost: TEST_COST })).toMatchObject({
      username: longName,
    });
  });

  it("validates scrypt cost with one shared rule", () => {
    expect(resolveScryptCost(2 ** 10)).toBe(2 ** 10);
    expect(resolveScryptCost(2 ** 15)).toBe(2 ** 15);
    for (const bad of [0, 1023, 1000, 2 ** 21, 1.5, Number.NaN]) {
      expect(() => resolveScryptCost(bad)).toThrow(/power of two from 1024 to 1048576/);
    }
  });
});
