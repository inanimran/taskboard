import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useTestDb } from "@taskboard/database/testing";
import { listUsers, verifyLoginWithHash } from "@taskboard/platform";
import { describe, expect, it, vi } from "vitest";
import { errorMessage, runUserSet } from "./cli";
import { addAccount } from "./test-util";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SERVER_DIR = resolve(ROOT, "apps", "server");

/** Runs the command as its own process, the way people do: about a second of start-up each time. */
function runAsProcess(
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

/** Runs the command in this process and answers the password prompt with `input`. */
async function run(databaseUrl: string, args: string[], input: string) {
  const printed = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await runUserSet(args, { databaseUrl, readPassword: async () => input.trimEnd() });
    return { status: 0, stdout: printed.mock.calls.join("\n"), stderr: "" };
  } catch (err) {
    return { status: 1, stdout: printed.mock.calls.join("\n"), stderr: errorMessage(err) };
  } finally {
    printed.mockRestore();
  }
}

describe("user:set", () => {
  it("creates the first owner with an email and then updates its password", async () => {
    const testDb = await useTestDb();

    const created = runAsProcess(
      testDb.url,
      ["--username", "alex", "--email", "alex@example.com"],
      "correct horse\n",
    );
    expect(created.status).toBe(0);
    expect(created.stdout).toContain('Created user "alex".');
    expect((await verifyLoginWithHash(testDb.db, "alex", "correct horse"))?.user).toMatchObject({
      username: "alex",
      email: "alex@example.com",
      role: "owner",
    });

    const updated = runAsProcess(testDb.url, [], "new correct horse\n");
    expect(updated.status).toBe(0);
    expect(updated.stdout).toContain('Updated user "alex".');
    expect(await verifyLoginWithHash(testDb.db, "alex", "correct horse")).toBeNull();
    expect(await verifyLoginWithHash(testDb.db, "alex", "new correct horse")).not.toBeNull();
  }, 30_000);

  it("defaults to the owner, selects accounts by name or email, and enables only with --enable", async () => {
    const testDb = await useTestDb();
    const created = await run(
      testDb.url,
      ["--username", "alex", "--email", "alex@example.com"],
      "correct horse",
    );
    expect(created.status).toBe(0);
    await addAccount(testDb.db, "blair", "blair password", { disabled: true });

    const ownerRename = await run(testDb.url, ["--username", "alex2", "--email", "owner2@example.com"], "");
    expect(ownerRename.status).toBe(0);
    expect((await verifyLoginWithHash(testDb.db, "owner2@example.com", "correct horse"))?.user).toMatchObject(
      {
        username: "alex2",
        role: "owner",
      },
    );

    const renamed = await run(
      testDb.url,
      ["--user", "blair@example.com", "--username", "casey", "--email", "b.updated@example.com"],
      "",
    );
    expect(renamed.status).toBe(0);
    expect(renamed.stdout).toContain('Updated user "casey".');
    const renamedBlair = (await listUsers(testDb.db)).find((user) => user.username === "casey");
    expect(renamedBlair).toMatchObject({ email: "b.updated@example.com", role: "member" });
    expect(renamedBlair?.disabledAt).not.toBeNull();

    const enabled = await run(testDb.url, ["--user", "casey", "--enable"], "");
    expect(enabled.status).toBe(0);
    const casey = (await listUsers(testDb.db)).find((user) => user.username === "casey");
    expect(casey).toMatchObject({ role: "member", disabledAt: null });
    expect(await verifyLoginWithHash(testDb.db, "casey", "blair password")).not.toBeNull();

    await addAccount(testDb.db, "dana", "dana password", { disabled: true });
    const changedWhileDisabled = await run(
      testDb.url,
      ["--user", "dana", "--password"],
      "dana new password\n",
    );
    expect(changedWhileDisabled.status).toBe(0);
    const danaDisabled = (await listUsers(testDb.db)).find((user) => user.username === "dana");
    expect(danaDisabled?.disabledAt).not.toBeNull();
    expect(await verifyLoginWithHash(testDb.db, "dana", "dana new password")).toBeNull();

    const enabledWithPassword = await run(
      testDb.url,
      ["--user", "dana", "--password", "--enable"],
      "dana enabled password\n",
    );
    expect(enabledWithPassword.status).toBe(0);
    const dana = (await listUsers(testDb.db)).find((user) => user.username === "dana");
    expect(dana?.disabledAt).toBeNull();
    expect(await verifyLoginWithHash(testDb.db, "dana", "dana enabled password")).not.toBeNull();

    const oldAdminFlag = await run(testDb.url, ["--admin"], "");
    expect(oldAdminFlag.status).toBe(1);
    expect(`${oldAdminFlag.stdout}${oldAdminFlag.stderr}`).toContain("Unknown argument");

    for (const args of [
      ["--user", "casey", "--password=secret-inline"],
      ["--user", "casey", "--password", "secret-separate"],
      ["--user", "casey", "secret-stray"],
    ]) {
      const rejected = await run(testDb.url, args, "");
      expect(rejected.status, args.join(" ")).toBe(1);
      const output = `${rejected.stdout}${rejected.stderr}`;
      expect(output).not.toContain("secret-");
    }
    expect(await verifyLoginWithHash(testDb.db, "alex2", "correct horse")).not.toBeNull();
  });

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
      const result = runAsProcess(testDb.url, [], "password\n", { MIGRATIONS_DIR: migrations });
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
