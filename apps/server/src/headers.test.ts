import { describe, expect, it } from "vitest";
import { setupApp } from "./test-util";

describe("security headers", () => {
  it("sends X-Content-Type-Options: nosniff on every response from one place", async () => {
    const { app } = await setupApp();
    const responses = await Promise.all([
      app.request("/healthz"),
      app.request("/does-not-exist"),
      app.request("/api/v1/workspaces/main/boards"),
      app.request("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    ]);
    for (const response of responses) {
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});
