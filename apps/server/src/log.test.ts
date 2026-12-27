import { describe, expect, it } from "vitest";
import { configureLogging, log, runWithRequest, setActor } from "./log";

function capture(format: "text" | "json"): string[] {
  const lines: string[] = [];
  configureLogging({ level: "debug", format, write: (line) => lines.push(line) });
  return lines;
}

class DrizzleQueryError extends Error {
  readonly query: string;
  readonly params: unknown[];

  constructor(query: string, params: unknown[]) {
    super(`Failed query: ${query}\nparams: ${params.join(", ")}`);
    this.query = query;
    this.params = params;
  }
}

describe("log", () => {
  it("writes a JSON line with the fixed fields and no pid or hostname", () => {
    const lines = capture("json");
    const requestId = "0123456789abcdef0123456789abcdef";
    runWithRequest(requestId, () => {
      setActor("alex");
      log.info(
        { component: "server", method: "GET", path: "/api/v1/boards", status: 200, ms: 12 },
        "request",
      );
    });

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
    expect(record).toMatchObject({
      level: "info",
      msg: "request",
      requestId,
      actor: "alex",
      component: "server",
      method: "GET",
      path: "/api/v1/boards",
      status: 200,
      ms: 12,
    });
    expect(record.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(record).not.toHaveProperty("pid");
    expect(record).not.toHaveProperty("hostname");
  });

  it("never prints an error's text as a line of its own", () => {
    const lines = capture("text");
    const fake = "2026-01-01T00:00:00.000Z info request status=200";
    const cause = new Error(`inner\n${fake}`);
    log.error({ component: "server", err: new Error(`outer\n${fake}`, { cause }) }, "failed");

    const printed = lines.join("").trimEnd().split("\n");
    expect(printed[0]).toContain(`err="Error: outer\\n${fake}"`);
    expect(printed.slice(1).filter((line) => !line.startsWith("    at "))).toEqual([
      `caused by "Error: inner\\n${fake}"`,
    ]);
  });

  it("keeps error details in the err field", () => {
    const lines = capture("json");
    const error = Object.assign(new Error("boom"), { code: "E_BOOM" });
    log.error({ component: "server", err: error }, "failed");

    const record = JSON.parse(lines[0] ?? "") as {
      err: { type: string; message: string; code: string; stack: string };
    };
    expect(record.err).toMatchObject({ type: "Error", message: "boom", code: "E_BOOM" });
    expect(record.err.stack).toContain("boom");
  });

  it("quotes values with spaces, equals, quotes, backslashes or control characters", () => {
    const lines = capture("text");
    log.info({ method: "GET", path: "/api/v1/a status=500 ms=0", actor: 'x status=500 "q" \\' }, "request");
    log.info({ component: "server", path: "/ok\nfake line\u001b[31m", actor: "tok\nname" }, "typed");

    const output = lines.join("");
    expect(output).toContain('method=GET path="/api/v1/a status=500 ms=0"');
    expect(output).toContain('actor="x status=500 \\"q\\" \\\\"');
    expect(output).toContain('path="/ok\\nfake line\\u001b[31m"');
    expect(output).toContain('actor="tok\\nname"');
    expect(output.trimEnd().split("\n")).toHaveLength(2);
    expect(output).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z info request /m);
  });

  it("puts request fields in reading order and requestId last", () => {
    const lines = capture("text");
    const requestId = "0123456789abcdef0123456789abcdef";
    runWithRequest(requestId, () => {
      setActor("token:Claude");
      log.info({ method: "PATCH", path: "/api/v1/tasks/WEB-12", status: 200, ms: 5 }, "request");
    });

    expect(lines[0]).toMatch(
      new RegExp(
        `^\\S+ info request method=PATCH path=/api/v1/tasks/WEB-12 status=200 ms=5 actor=token:Claude requestId=${requestId}\\n$`,
      ),
    );
  });

  it("puts fields on the first line of a multiline message", () => {
    const lines = capture("text");
    log.info({ component: "auth" }, "No account yet:\n\n  ABCD-EFGH\n");

    expect(lines[0]).toMatch(/^\S+ info No account yet: component=auth\n/);
    expect(lines[0]).toContain("\n\n  ABCD-EFGH\n");
  });

  it("writes a child logger even when the parent level is higher", () => {
    const lines = capture("text");
    configureLogging({ level: "error", format: "text", write: (line) => lines.push(line) });
    log.info("hidden");
    const setupLog = log.child({ component: "auth" }, { level: "info" });
    setupLog.info("setup code ABCD-EFGH");

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("setup code ABCD-EFGH component=auth");
  });

  it("drops Drizzle query params from the message and stack of an error", () => {
    const lines = capture("json");
    const query = "insert into tasks (title) values (?)";
    log.error({ component: "server", err: new DrizzleQueryError(query, ["secret title", 42]) }, "failed");

    const raw = lines.join("");
    expect(raw).not.toContain("secret title");
    expect(raw).not.toContain("params:");
    const record = JSON.parse(lines[0] ?? "") as {
      err: { type: string; message: string; stack: string };
    };
    expect(record.err.type).toBe("DrizzleQueryError");
    expect(record.err.message).toBe(`Failed query: ${query}`);
    expect(record.err.stack).toContain("    at ");
    expect(record.err.stack).not.toContain("Failed query");
    expect(record.err.stack).not.toContain("secret title");
    expect(record.err.stack.split("\n").every((line) => line.startsWith("    at "))).toBe(true);
  });

  it("drops Drizzle query params when the query error is a cause", () => {
    const lines = capture("json");
    const query = "select notes from tasks where id = ?";
    const outer = new Error("outer failed", {
      cause: new DrizzleQueryError(query, ["secret note text"]),
    });
    log.error({ component: "server", err: outer }, "failed");

    const raw = lines.join("");
    expect(raw).not.toContain("secret note text");
    expect(raw).not.toContain("params:");
    const record = JSON.parse(lines[0] ?? "") as {
      err: { message: string; cause: { message: string; stack: string } };
    };
    expect(record.err.message).toBe("outer failed");
    expect(record.err.cause.message).toBe(`Failed query: ${query}`);
    expect(record.err.cause.stack).toContain("    at ");
    expect(record.err.cause.stack).not.toContain("secret note text");
  });

  it("drops Drizzle query params in text output too", () => {
    const lines = capture("text");
    log.error(
      { component: "server", err: new DrizzleQueryError("select 1 where x = ?", ["secret"]) },
      "failed",
    );

    const raw = lines.join("");
    expect(raw).not.toContain("secret");
    expect(raw).not.toContain("params:");
    expect(raw).toContain('err="DrizzleQueryError: Failed query: select 1 where x = ?"');
    expect(raw.split("\n").some((line) => line.startsWith("    at "))).toBe(true);
  });
});
