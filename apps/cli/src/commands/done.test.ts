import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskboardApiError } from "@taskboard/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./done";

const completed = {
  completedIds: ["t1"],
  spawned: null,
  spawnedOccurrences: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("done", () => {
  let dir: string;
  const oldXdg = process.env.XDG_CONFIG_HOME;
  const oldUrl = process.env.TASKBOARD_URL;
  const oldToken = process.env.TASKBOARD_TOKEN;
  const originalFetch = globalThis.fetch;
  let out: string[];
  let errs: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
    process.env.XDG_CONFIG_HOME = dir;
    process.env.TASKBOARD_URL = "http://tasks.example:4820";
    process.env.TASKBOARD_TOKEN = "test-token";
    out = [];
    errs = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      out.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      errs.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldXdg;
    if (oldUrl === undefined) delete process.env.TASKBOARD_URL;
    else process.env.TASKBOARD_URL = oldUrl;
    if (oldToken === undefined) delete process.env.TASKBOARD_TOKEN;
    else process.env.TASKBOARD_TOKEN = oldToken;
    rmSync(dir, { recursive: true, force: true });
  });

  it("completes the valid tasks, reports each missing one and exits 1", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      if (method === "POST" && url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1/complete")) {
        return jsonResponse(completed);
      }
      if (method === "POST" && url.endsWith("/api/v1/workspaces/_self/tasks/WEB-9999/complete")) {
        return jsonResponse({ error: { code: "not_found", message: "Task not found" } }, 404);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as typeof fetch;

    const code = await run(["WEB-1", "WEB-9999"]);

    expect(code).toBe(1);
    expect(out.join("")).toBe("Completed WEB-1\n");
    expect(errs.join("")).toBe("error: WEB-9999: Task not found\n");
  });

  it("keeps --json stdout as an array of the successful results", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      if (method === "POST" && url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1/complete")) {
        return jsonResponse(completed);
      }
      if (method === "POST" && url.endsWith("/api/v1/workspaces/_self/tasks/WEB-9999/complete")) {
        return jsonResponse({ error: { code: "not_found", message: "Task not found" } }, 404);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as typeof fetch;

    const code = await run(["--json", "WEB-1", "WEB-9999"]);

    expect(code).toBe(1);
    expect(JSON.parse(out.join(""))).toEqual([{ identifier: "WEB-1", ...completed }]);
    expect(errs.join("")).toBe("error: WEB-9999: Task not found\n");
  });

  it("stops at once on a network error but prints what completed", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (method === "POST" && url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1/complete")) {
        return jsonResponse(completed);
      }
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    await expect(run(["WEB-1", "WEB-2", "WEB-3"])).rejects.toMatchObject({
      status: 0,
      code: "network",
    });

    expect(calls).toHaveLength(2);
    expect(out.join("")).toBe("Completed WEB-1\n");
    expect(errs.join("")).toBe("");
  });

  it("writes an empty --json array when the first request cannot reach the server", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;

    await expect(run(["--json", "WEB-1", "WEB-2"])).rejects.toMatchObject({
      status: 0,
      code: "network",
    });

    expect(JSON.parse(out.join(""))).toEqual([]);
    expect(errs.join("")).toBe("");
  });

  it("stops at once when the token is refused and still writes successful --json results", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (method === "POST" && url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1/complete")) {
        return jsonResponse(completed);
      }
      return jsonResponse({ error: { code: "unauthorized", message: "Invalid API token" } }, 401);
    }) as typeof fetch;

    const failure = await run(["--json", "WEB-1", "WEB-2", "WEB-3"]).catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(TaskboardApiError);
    expect((failure as TaskboardApiError).status).toBe(401);
    expect(calls).toHaveLength(2);
    expect(JSON.parse(out.join(""))).toEqual([{ identifier: "WEB-1", ...completed }]);
    expect(errs.join("")).toBe("");
  });
});
