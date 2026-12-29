import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCtx, listAllWorkspaces, tx, updateTask } from "@taskboard/core";
import { testDatabaseUrl, useTestDb } from "@taskboard/database/testing";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SERVER_DIR = resolve(ROOT, "apps", "server");
const PLACEHOLDER_DB = "postgres://taskboard:taskboard@127.0.0.1:5440/taskboard";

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

function httpRequest(options: {
  port: number;
  path: string;
  method?: string;
  localAddress?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolveResponse, rejectResponse) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: options.port,
        path: options.path,
        method: options.method ?? "GET",
        localAddress: options.localAddress,
        headers: options.headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolveResponse({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", rejectResponse);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function baseEnv(databaseUrl: string, port: number): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    DATABASE_URL: databaseUrl,
    PORT: String(port),
    HOST: "127.0.0.1",
    TASKBOARD_SCRYPT_COST: "1024",
    TASKBOARD_TEST_EXIT_PAUSE_MS: "1",
  };
}

function runServer(env: Record<string, string>) {
  return spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: SERVER_DIR,
    env,
    encoding: "utf8",
    timeout: 25_000,
  });
}

type RunningServer = {
  child: ChildProcess;
  output: () => string;
  waitFor: (pattern: RegExp) => Promise<string>;
  waitForExit: (timeoutMs?: number) => Promise<number>;
  stop: () => Promise<void>;
};

function launch(env: Record<string, string>): RunningServer {
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: SERVER_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const append = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);

  const waitFor = (pattern: RegExp): Promise<string> =>
    new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const cleanup = () => {
        child.stdout?.off("data", check);
        child.stderr?.off("data", check);
        child.off("exit", onExit);
      };
      const check = () => {
        if (settled) return;
        if (!pattern.test(output)) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolveReady(output);
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        rejectReady(new Error(`server exited early (${code ?? signal}): ${output}`));
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectReady(new Error(`timed out waiting for server output: ${output}`));
      }, 20_000);
      child.stdout?.on("data", check);
      child.stderr?.on("data", check);
      child.once("exit", onExit);
      check();
    });

  const waitForExit = (timeoutMs = 25_000): Promise<number> =>
    new Promise((resolveExit, rejectExit) => {
      if (child.exitCode !== null) {
        resolveExit(child.exitCode);
        return;
      }
      const timer = setTimeout(() => {
        child.off("exit", onExit);
        rejectExit(new Error(`server did not exit: ${output}`));
      }, timeoutMs);
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        if (code === null) rejectExit(new Error(`server ended with ${signal}: ${output}`));
        else resolveExit(code);
      };
      child.once("exit", onExit);
    });

  const stop = async () => {
    if (child.exitCode !== null) return;
    const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
    child.kill("SIGTERM");
    await Promise.race([exited, new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 5000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
  };

  return { child, output: () => output, waitFor, waitForExit, stop };
}

describe("shutdown", () => {
  it("finishes a running write after SIGTERM, ends streams and refuses new requests", async () => {
    const testDb = await useTestDb();
    const port = await freePort();
    const server = launch({
      ...baseEnv(testDb.url, port),
      TASKBOARD_USERNAME: "alex",
      TASKBOARD_EMAIL: "alex@example.com",
      TASKBOARD_PASSWORD: "correct horse",
    });
    let releaseLock: (() => void) | undefined;
    let locking: Promise<unknown> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      await server.waitFor(/taskboard listening/);
      const base = `http://127.0.0.1:${port}`;
      const login = await fetch(`${base}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({ username: "alex", password: "correct horse" }),
      });
      expect(login.status).toBe(200);
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const authHeaders = { Cookie: cookie, "X-Taskboard": "1", "Content-Type": "application/json" };
      const boardRes = await fetch(`${base}/api/v1/workspaces/main/boards`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: "Shutdown" }),
      });
      expect(boardRes.status).toBe(201);
      const board = (await boardRes.json()) as { id: string };
      const taskRes = await fetch(`${base}/api/v1/workspaces/main/tasks`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ title: "Slow", boardId: board.id }),
      });
      expect(taskRes.status).toBe(201);
      const task = (await taskRes.json()) as { id: string };

      const stream = await fetch(`${base}/api/v1/workspaces/main/events`, {
        headers: { Cookie: cookie, Accept: "text/event-stream" },
      });
      expect(stream.status).toBe(200);
      reader = stream.body?.getReader();
      if (!reader) throw new Error("expected an SSE stream body");

      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const [workspace] = await listAllWorkspaces(testDb.db);
      if (!workspace) throw new Error("workspace missing");
      const lockCtx = createCtx({
        db: testDb.db,
        actor: "test",
        userId: null,
        role: null,
        now: () => new Date(),
        tz: "UTC",
        workspace,
      });
      locking = tx(lockCtx, async (ctx) => {
        await updateTask(ctx, task.id, { title: "Held" });
        markLocked();
        await hold;
      });
      await locked;

      const patchPromise = fetch(`${base}/api/v1/workspaces/main/tasks/${task.id}`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ title: "Finished" }),
      });
      let settled = false;
      void patchPromise.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(settled).toBe(false);

      server.child.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 100));

      let refused = false;
      try {
        const res = await fetch(`${base}/healthz`);
        refused = res.status === 503;
      } catch {
        refused = true;
      }
      expect(refused).toBe(true);

      let streamEnded = false;
      const ended = (async () => {
        while (!streamEnded) {
          const chunk = await reader?.read();
          if (!chunk || chunk.done) streamEnded = true;
        }
      })();
      await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 1500))]);
      expect(streamEnded).toBe(true);

      releaseLock?.();
      await locking;
      const patchRes = await patchPromise;
      expect(patchRes.status).toBe(200);
      expect(await patchRes.json()).toMatchObject({ id: task.id, title: "Finished" });
      expect(await server.waitForExit(8_000)).toBe(0);
    } finally {
      releaseLock?.();
      if (locking !== undefined) await locking.catch(() => undefined);
      reader?.cancel().catch(() => undefined);
      await server.stop();
    }
  }, 30_000);

  it("shuts down quickly when no requests are running", async () => {
    const testDb = await useTestDb();
    const port = await freePort();
    const server = launch({ ...baseEnv(testDb.url, port) });
    try {
      await server.waitFor(/taskboard listening/);
      const started = Date.now();
      server.child.kill("SIGTERM");
      expect(await server.waitForExit(5_000)).toBe(0);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await server.stop();
    }
  }, 30_000);
});

describe("startup settings", () => {
  it("refuses an invalid TASKBOARD_SCRYPT_COST before listening", async () => {
    const port = await freePort();
    const result = runServer({
      ...baseEnv(PLACEHOLDER_DB, port),
      TASKBOARD_SCRYPT_COST: "1000",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("TASKBOARD_SCRYPT_COST");
    expect(result.stdout).toContain("power of two from 1024 to 1048576");
    expect(result.stdout).not.toContain("    at ");
  }, 30_000);

  it("refuses an invalid LOG_FORMAT with a clear message", async () => {
    const port = await freePort();
    const result = runServer({ ...baseEnv(PLACEHOLDER_DB, port), LOG_FORMAT: "pretty" });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("LOG_FORMAT");
    expect(result.stdout).toContain("Invalid environment configuration");
    expect(result.stdout).not.toContain("    at ");
  }, 30_000);

  it("refuses a missing DATABASE_URL with a clear message", async () => {
    const port = await freePort();
    const env = baseEnv(PLACEHOLDER_DB, port);
    delete env.DATABASE_URL;
    const result = runServer(env);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "DATABASE_URL: needs a Postgres address such as postgres://user:password@host:5432/taskboard",
    );
    expect(result.stdout).not.toContain("    at ");
  }, 30_000);

  it("retries an unreachable database for a while, then exits with a clear message", async () => {
    const port = await freePort();
    const dbPort = await freePort();
    const result = runServer({
      ...baseEnv(`postgres://taskboard:secret-pass@127.0.0.1:${dbPort}/taskboard`, port),
      TASKBOARD_TEST_DATABASE_WAIT_MS: "100",
    });
    expect(result.status).toBe(1);
    expect(result.stdout.match(/waiting for the database to accept connections/g)).toHaveLength(1);
    expect(result.stdout).toContain("cannot reach the database");
    expect(result.stdout).toContain("check DATABASE_URL");
    expect(result.stdout).not.toContain("secret-pass");
    expect(result.stdout).not.toContain("    at ");
  }, 30_000);

  it("fails at once when the named database does not exist", async () => {
    const port = await freePort();
    const url = new URL(testDatabaseUrl());
    url.pathname = `/tb_missing_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const result = runServer(baseEnv(url.toString(), port));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("does not exist");
    expect(result.stdout).not.toContain(url.password);
    expect(result.stdout).not.toContain("    at ");
  }, 30_000);

  it("prints the setup code on its own line even when LOG_LEVEL is error", async () => {
    const testDb = await useTestDb();
    const port = await freePort();
    const server = launch({ ...baseEnv(testDb.url, port), LOG_LEVEL: "error" });
    try {
      const output = await server.waitFor(/^ {2}([A-Z0-9]{4}-[A-Z0-9]{4})$/m);
      const code = output.match(/^ {2}([A-Z0-9]{4}-[A-Z0-9]{4})$/m)?.[1];
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(output).toContain("No account yet.");
      expect(output).not.toContain("taskboard listening");
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("warns once about an unknown TZ, uses UTC and still starts", async () => {
    const testDb = await useTestDb();
    const port = await freePort();
    const server = launch({
      ...baseEnv(testDb.url, port),
      TASKBOARD_USERNAME: "alex",
      TASKBOARD_EMAIL: "alex@example.com",
      TASKBOARD_PASSWORD: "correct horse",
      TZ: "Mars/Olympus_Mons",
    });
    try {
      await server.waitFor(/taskboard listening/);
      const login = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({ username: "alex", password: "correct horse" }),
      });
      expect(login.status).toBe(200);
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const settings = await fetch(`http://127.0.0.1:${port}/api/v1/workspaces/main/settings`, {
        headers: { Cookie: cookie },
      });
      expect(settings.status).toBe(200);
      expect(await settings.json()).toMatchObject({
        personal: { timezone: "UTC" },
        shared: { timezone: "UTC" },
      });
      const output = server.output();
      expect(output.match(/unknown TZ/g)).toHaveLength(1);
      expect(output).toContain('unknown TZ "Mars/Olympus_Mons"');
      expect(output).toContain("using UTC");
    } finally {
      await server.stop();
    }
  }, 30_000);

  it("refuses a second server on the same database with a clear message", async () => {
    const testDb = await useTestDb();
    const port = await freePort();
    const first = launch({
      ...baseEnv(testDb.url, port),
      TASKBOARD_USERNAME: "alex",
      TASKBOARD_EMAIL: "alex@example.com",
      TASKBOARD_PASSWORD: "correct horse",
    });
    let second: RunningServer | undefined;
    try {
      await first.waitFor(/taskboard listening/);
      const secondPort = await freePort();
      second = launch({ ...baseEnv(testDb.url, secondPort), TASKBOARD_TEST_LOCK_WAIT_MS: "150" });
      const code = await second.waitForExit(10_000);
      expect(code).toBe(1);
      expect(second.output()).toContain("another taskboard server is already using this database");
    } finally {
      await second?.stop();
      await first.stop();
    }
  }, 30_000);

  it("throttles and logs by the real socket address with TRUST_PROXY unset", async () => {
    const testDb = await useTestDb();
    const port = await freePort();
    const server = launch({
      ...baseEnv(testDb.url, port),
      TRUST_PROXY: "0",
      TASKBOARD_USERNAME: "alex",
      TASKBOARD_EMAIL: "alex@example.com",
      TASKBOARD_PASSWORD: "correct horse",
    });
    try {
      await server.waitFor(/taskboard listening/);
      const login = (localAddress: string, password: string) =>
        httpRequest({
          port,
          path: "/api/v1/auth/login",
          method: "POST",
          localAddress,
          headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
          body: JSON.stringify({ username: "alex", password }),
        });
      for (let i = 0; i < 5; i++) {
        expect((await login("127.0.0.1", "wrong password")).status).toBe(401);
      }
      expect((await login("127.0.0.1", "correct horse")).status).toBe(429);
      const allowed = await login("127.0.0.2", "correct horse");
      expect(allowed.status).toBe(200);
      const output = server.output();
      expect(output).toContain("ip=127.0.0.1");
      expect(output).toContain("ip=127.0.0.2");
    } finally {
      await server.stop();
    }
  }, 30_000);
});
