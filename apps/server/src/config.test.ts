import { describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, loadConfig, planStartupAccount } from "./config";

describe("APP_NAME", () => {
  it("defaults, trims, strips matching quotes and rejects long names", () => {
    expect(loadConfig({}).appName).toBe(DEFAULT_APP_NAME);
    expect(loadConfig({ APP_NAME: '  "My Tasks"  ' }).appName).toBe("My Tasks");
    expect(loadConfig({ APP_NAME: "'Home & Co'" }).appName).toBe("Home & Co");
    expect(loadConfig({ APP_NAME: '""' }).appName).toBe(DEFAULT_APP_NAME);
    expect(loadConfig({ APP_NAME: '"unpaired' }).appName).toBe('"unpaired');
    expect(() => loadConfig({ APP_NAME: "x".repeat(41) })).toThrow(/APP_NAME.*40/);
  });
});

describe("planStartupAccount", () => {
  it("uses env credentials only without an account, setup mode with neither and refuses half a pair", () => {
    expect(planStartupAccount({ hasUser: true })).toEqual({ kind: "existing" });
    expect(planStartupAccount({ hasUser: true, username: "a", password: "b" })).toEqual({
      kind: "existing",
    });
    expect(planStartupAccount({ hasUser: false, username: "a", password: "b" })).toEqual({
      kind: "bootstrap",
      username: "a",
      password: "b",
    });
    expect(planStartupAccount({ hasUser: false })).toEqual({ kind: "setup" });
    expect(planStartupAccount({ hasUser: false, username: "a" }).kind).toBe("invalid");
    expect(planStartupAccount({ hasUser: false, password: "b" }).kind).toBe("invalid");
  });
});
