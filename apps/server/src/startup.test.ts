import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, openDb } from "@taskboard/core";
import { bootstrapUser } from "@taskboard/platform";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SERVER_DIR = resolve(ROOT, "apps", "server");

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

function baseEnv(dataDir: string, port: number): Record<string, string> {
  return {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(port),
    HOST: "127.0.0.1",
    BACKUP_INTERVAL_HOURS: "0",
    TASKBOARD_SCRYPT_COST: "1024",
    TASKBOARD_TEST_EXIT_PAUSE_MS: "1",
  } as Record<string, string>;
}

describe("startup settings", () => {
  it("refuses an invalid TASKBOARD_SCRYPT_COST before listening", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "taskboard-scrypt-"));
    const port = await freePort();
    try {
      const db = openDb(join(dataDir, "taskboard.db"));
      await bootstrapUser(db, { username: "alex", password: "correct horse" }, { cost: 1024 });
      closeDb(db);

      const result = spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
        cwd: SERVER_DIR,
        env: { ...baseEnv(dataDir, port), TASKBOARD_SCRYPT_COST: "1000" },
        encoding: "utf8",
        timeout: 20_000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("TASKBOARD_SCRYPT_COST");
      expect(result.stderr).toContain("power of two from 1024 to 1048576");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("warns once about an unknown TZ, uses UTC and still starts", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "taskboard-tz-"));
    const port = await freePort();
    const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: SERVER_DIR,
      env: {
        ...baseEnv(dataDir, port),
        TASKBOARD_USERNAME: "alex",
        TASKBOARD_PASSWORD: "correct horse",
        TZ: "Mars/Olympus_Mons",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    try {
      await new Promise<void>((resolveReady, rejectReady) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          rejectReady(new Error(`server did not start: ${output}`));
        }, 20_000);
        const check = () => {
          if (settled || !output.includes("taskboard listening")) return;
          settled = true;
          clearTimeout(timer);
          resolveReady();
        };
        child.stdout.on("data", check);
        child.stderr.on("data", check);
        child.on("exit", (code, signal) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectReady(new Error(`server exited early (${code ?? signal}): ${output}`));
        });
        check();
      });

      const login = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({ username: "alex", password: "correct horse" }),
      });
      expect(login.status).toBe(200);
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const settings = await fetch(`http://127.0.0.1:${port}/api/v1/settings`, {
        headers: { Cookie: cookie },
      });
      expect(settings.status).toBe(200);
      expect((await settings.json()) as { timezone: string }).toMatchObject({ timezone: "UTC" });
      expect(output.match(/unknown TZ/g)).toHaveLength(1);
      expect(output).toContain('unknown TZ "Mars/Olympus_Mons"');
      expect(output).toContain("using UTC");
    } finally {
      if (child.exitCode === null) {
        const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
        child.kill("SIGTERM");
        await Promise.race([exited, new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 5000))]);
        if (child.exitCode === null) child.kill("SIGKILL");
      }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 30_000);
});
