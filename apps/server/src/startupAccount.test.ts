import { describe, expect, it } from "vitest";
import { planStartupAccount } from "./startupAccount";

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
