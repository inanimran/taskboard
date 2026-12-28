import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useTestDb } from "@taskboard/database/testing";
import { verifyLogin } from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import { addAccount } from "./test-util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SERVER_DIR = resolve(ROOT, "apps", "server");

function runUserSet(
  databaseUrl: string,
  args: string[],
  input: string,
  extraEnv: Record<string, string> = {},
) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: SERVER_DIR,
    env: {
      ...env,
      DATABASE_URL: databaseUrl,
      TASKBOARD_SCRYPT_COST: "1024",
      ...extraEnv,
    },
    input,
    encoding: "utf8",
    timeout: 25_000,
  });
}

describe("user:set", () => {
  it("creates the account and then updates its password", async () => {
    const testDb = await useTestDb();

    const created = runUserSet(testDb.url, ["--username", "alex"], "correct horse\n");
    expect(created.status).toBe(0);
    expect(created.stdout).toContain('Created user "alex".');
    expect(await verifyLogin(testDb.db, "alex", "correct horse")).not.toBeNull();

    const updated = runUserSet(testDb.url, [], "new correct horse\n");
    expect(updated.status).toBe(0);
    expect(updated.stdout).toContain('Updated credentials for user "alex".');
    expect(await verifyLogin(testDb.db, "alex", "correct horse")).toBeNull();
    expect(await verifyLogin(testDb.db, "alex", "new correct horse")).not.toBeNull();
  }, 30_000);

  it("refuses to guess when more than one account exists", async () => {
    const testDb = await useTestDb();
    expect(runUserSet(testDb.url, ["--username", "alex"], "correct horse\n").status).toBe(0);
    await addAccount(testDb.db, "blair", "blair password");

    const result = runUserSet(testDb.url, [], "new password\n");
    expect(result.status).toBe(1);
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toContain("2 accounts");
    expect(output).toContain("single account");
    expect(await verifyLogin(testDb.db, "alex", "correct horse")).not.toBeNull();
    expect(await verifyLogin(testDb.db, "blair", "blair password")).not.toBeNull();
  }, 30_000);

  it("does not print query params or connection strings on errors", async () => {
    const testDb = await useTestDb();
    const migrations = mkdtempSync(join(tmpdir(), "taskboard-cli-migrate-"));
    try {
      mkdirSync(join(migrations, "meta"), { recursive: true });
      const tag = "0000_bad";
      writeFileSync(
        join(migrations, `${tag}.sql`),
        "select 'postgres://taskboard:secret-pass@db:5432/taskboard'::int;",
      );
      writeFileSync(
        join(migrations, "meta", "_journal.json"),
        JSON.stringify({
          version: "7",
          dialect: "postgresql",
          entries: [
            {
              idx: 0,
              version: "7",
              when: Date.now() + 100_000,
              tag,
              breakpoints: true,
            },
          ],
        }),
      );
      const result = runUserSet(testDb.url, [], "password\n", { MIGRATIONS_DIR: migrations });
      expect(result.status).toBe(1);
      const output = `${result.stdout}${result.stderr}`;
      expect(output).toContain("[database url]");
      expect(output).not.toContain("secret-pass");
      expect(output).not.toContain("postgres://");
    } finally {
      rmSync(migrations, { recursive: true, force: true });
    }
  }, 30_000);
});
