import { createClient, TaskboardApiError } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { describeError } from "./errors";

describe("error reporting", () => {
  it("names the server address when it cannot be reached, never the token", async () => {
    const client = createClient({
      baseUrl: "http://127.0.0.1:4899/",
      token: "secret-token",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    let caught: unknown;
    try {
      await client.workspace("main").tasks.list();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(TaskboardApiError);
    expect((caught as TaskboardApiError).status).toBe(0);
    expect((caught as TaskboardApiError).code).toBe("network");
    const described = describeError(caught);
    expect(described).toEqual({
      exitCode: 1,
      message: "Could not reach taskboard at http://127.0.0.1:4899. Is the server running?",
    });
    expect(described.message).not.toContain("secret-token");
  });
});
