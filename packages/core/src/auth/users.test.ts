import { describe, expect, it } from "vitest";
import { openDb } from "../db";
import * as schema from "../schema";
import { bootstrapUser, getUser, verifyLogin } from "./users";

const TEST_COST = 2 ** 10;

describe("users", () => {
  it("bootstraps the single account only once and stores a scrypt hash", async () => {
    const db = openDb(":memory:");

    expect(
      await bootstrapUser(db, { username: "alex", password: "first-password" }, { cost: TEST_COST }),
    ).toBe(true);
    expect(
      await bootstrapUser(db, { username: "other", password: "second-password" }, { cost: TEST_COST }),
    ).toBe(false);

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
});
