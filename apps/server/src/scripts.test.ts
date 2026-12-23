import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, openDb } from "@taskboard/core";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function runScript(name: string, env: Record<string, string>, args: string[] = []) {
  return spawnSync("sh", [resolve(ROOT, "scripts", name), ...args], {
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 20_000,
  });
}

const hasSqlite3 = spawnSync("sqlite3", ["--version"]).status === 0;

describe("backup.sh and restore.sh", () => {
  // The scripts need the sqlite3 command here; CI always has it, so there it must run.
  it.skipIf(!hasSqlite3 && !process.env.CI)(
    "backs up and restores a temporary database without Docker",
    () => {
      const tempDir = mkdtempSync(join(tmpdir(), "taskboard-scripts-"));
      try {
        const dataDir = join(tempDir, "data");
        const backupDir = join(tempDir, "backups");
        const binDir = join(tempDir, "bin");
        mkdirSync(dataDir, { recursive: true });
        mkdirSync(binDir, { recursive: true });
        // restore.sh stops/starts the configured service; a stub keeps this run Docker-free.
        const docker = join(binDir, "docker");
        writeFileSync(docker, "#!/bin/sh\nexit 0\n");
        chmodSync(docker, 0o755);
        const env = {
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          DATA_DIR: dataDir,
          BACKUP_DIR: backupDir,
        };

        const dbPath = join(dataDir, "taskboard.db");
        const first = openDb(dbPath);
        first.$client.exec("INSERT INTO boards (id, name, key) VALUES ('b1', 'Before', 'BEF')");
        closeDb(first);

        const backup = runScript("backup.sh", env);
        expect(backup.status).toBe(0);
        const backups = readdirSync(backupDir).filter((name) => /^taskboard-\d{8}-\d{6}\.db\.gz$/.test(name));
        expect(backups).toHaveLength(1);
        const backupPath = join(backupDir, backups[0] ?? "");
        expect(statSync(backupPath).mode & 0o777).toBe(0o600);

        const second = openDb(dbPath);
        second.$client.exec("INSERT INTO boards (id, name, key) VALUES ('b2', 'After', 'AFT')");
        closeDb(second);

        const restore = runScript("restore.sh", { ...env, COMPOSE_FILE: join(tempDir, "compose.yaml") }, [
          backupPath,
        ]);
        expect(restore.status, `${restore.stdout}\n${restore.stderr}`).toBe(0);

        expect(statSync(dbPath).mode & 0o777).toBe(0o600);
        const preRestore = readdirSync(dataDir).filter((name) =>
          name.startsWith("taskboard.db.pre-restore-"),
        );
        expect(preRestore).toHaveLength(1);
        expect(statSync(join(dataDir, preRestore[0] ?? "")).mode & 0o777).toBe(0o600);
        expect(readdirSync(dataDir).filter((name) => name.startsWith(".restore-"))).toEqual([]);

        const restored = openDb(dbPath);
        const boards = restored.$client.prepare("SELECT id FROM boards ORDER BY id").all() as {
          id: string;
        }[];
        closeDb(restored);
        expect(boards.map((board) => board.id)).toEqual(["b1"]);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );
});
