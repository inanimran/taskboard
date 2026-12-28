import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./ls";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const task = (identifier: string, fields: Record<string, unknown>) => ({
  id: identifier.toLowerCase(),
  identifier,
  boardId: "b1",
  stageId: null,
  title: identifier,
  status: "open",
  priority: "none",
  dueAt: null,
  dependsOn: [],
  ...fields,
});

describe("ls --due overdue", () => {
  let dir: string;
  const oldXdg = process.env.XDG_CONFIG_HOME;
  const oldUrl = process.env.TASKBOARD_URL;
  const oldToken = process.env.TASKBOARD_TOKEN;
  const originalFetch = globalThis.fetch;
  let out: string[];
  let calls: string[];

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-23T15:00:00.000Z"), toFake: ["Date"] });
    dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
    process.env.XDG_CONFIG_HOME = dir;
    process.env.TASKBOARD_URL = "http://tasks.example:4820";
    process.env.TASKBOARD_TOKEN = "test-token";
    out = [];
    calls = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      out.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
  });

  afterEach(() => {
    vi.useRealTimers();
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

  function mockTasks(respond: (url: URL) => { tasks: unknown[]; total: number }) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/api/v1/settings")) {
        return jsonResponse({
          personal: { timezone: "UTC", timeFormat: "24h" },
          shared: { timezone: "UTC" },
        });
      }
      if (url.endsWith("/api/v1/boards/b1/stages")) return jsonResponse([]);
      if (url.includes("/api/v1/tasks?")) return jsonResponse(respond(new URL(url)));
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;
  }

  it("asks through today and filters with the display's overdue rule", async () => {
    const tasks = [
      task("WEB-1", { dueAt: "2026-12-22" }),
      task("WEB-2", { dueAt: "2026-12-23T10:00:00.000Z" }),
      task("WEB-3", { dueAt: "2026-12-23T18:00:00.000Z" }),
      task("WEB-4", { dueAt: "2026-12-22", status: "done" }),
      task("WEB-5", { dueAt: "2026-12-23" }),
    ];
    mockTasks(() => ({ tasks, total: tasks.length }));

    await run(["--status", "all", "--due", "overdue", "--limit", "1"]);

    const listCall = calls.find((call) => call.includes("/api/v1/tasks?")) ?? "";
    const query = new URL(listCall.slice(listCall.indexOf("http"))).searchParams;
    expect(query.get("dueTo")).toBe("2026-12-23");
    const text = out.join("");
    expect(text).toContain("WEB-1");
    expect(text).not.toContain("WEB-2");
    expect(text).not.toContain("WEB-3");
    expect(text).not.toContain("WEB-4");
    expect(text).not.toContain("WEB-5");
    expect(text).toContain("Showing 1 of 2 tasks");
  });

  it("pages through server results before filtering and applies --limit to overdue tasks", async () => {
    const first = task("WEB-1", { dueAt: "2026-12-22" });
    const second = task("WEB-2", { dueAt: "2026-12-23T10:00:00.000Z" });
    const later = task("WEB-3", { dueAt: "2026-12-23T18:00:00.000Z" });
    mockTasks((url) => {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      if (offset === 0) return { tasks: [first, later], total: 3 };
      return { tasks: [second], total: 3 };
    });

    await run(["--due", "overdue", "--limit", "2"]);

    const listCalls = calls.filter((call) => call.includes("/api/v1/tasks?"));
    expect(listCalls).toHaveLength(2);
    expect(new URL(listCalls[1]?.slice(listCalls[1].indexOf("http")) ?? "").searchParams.get("offset")).toBe(
      "2",
    );
    const text = out.join("");
    expect(text).toContain("WEB-1");
    expect(text).toContain("WEB-2");
    expect(text).not.toContain("WEB-3");
    expect(text).not.toContain("Showing");
  });

  it("keeps the filtered total in JSON", async () => {
    const tasks = [
      task("WEB-1", { dueAt: "2026-12-22" }),
      task("WEB-2", { dueAt: "2026-12-23T10:00:00.000Z" }),
      task("WEB-3", { dueAt: "2026-12-22", status: "done" }),
    ];
    mockTasks(() => ({ tasks, total: tasks.length }));

    await run(["--json", "--status", "all", "--due", "overdue", "--limit", "1"]);

    const body = JSON.parse(out.join(""));
    expect(body.total).toBe(2);
    expect(body.tasks.map((item: { identifier: string }) => item.identifier)).toEqual(["WEB-1"]);
  });
});
