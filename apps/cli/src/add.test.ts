import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "./commands/add";

describe("add on a fresh server", () => {
  it("leaves the board out when none exists and none was asked for", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
    const oldXdg = process.env.XDG_CONFIG_HOME;
    const oldUrl = process.env.TASKBOARD_URL;
    const oldToken = process.env.TASKBOARD_TOKEN;
    const originalFetch = globalThis.fetch;
    let taskBody: Record<string, unknown> | undefined;
    const requests: string[] = [];

    try {
      process.env.XDG_CONFIG_HOME = dir;
      process.env.TASKBOARD_URL = "http://fresh.example:4820";
      process.env.TASKBOARD_TOKEN = "test-token";

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = init?.method ?? "GET";
        requests.push(`${method} ${url}`);
        if (url.endsWith("/api/v1/workspaces/_self/boards") && method === "GET") {
          return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url.endsWith("/api/v1/workspaces/_self/tasks") && method === "POST") {
          taskBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(
            JSON.stringify({ id: "t1", identifier: "PER-1", title: "Write release notes" }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      }) as typeof fetch;

      await run(["Write release notes"]);

      expect(requests).toContain("GET http://fresh.example:4820/api/v1/workspaces/_self/boards");
      expect(taskBody).toBeDefined();
      expect(taskBody?.title).toBe("Write release notes");
      expect(taskBody && "boardId" in taskBody).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = oldXdg;
      if (oldUrl === undefined) delete process.env.TASKBOARD_URL;
      else process.env.TASKBOARD_URL = oldUrl;
      if (oldToken === undefined) delete process.env.TASKBOARD_TOKEN;
      else process.env.TASKBOARD_TOKEN = oldToken;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
