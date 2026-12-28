import { describe, expect, it } from "vitest";
import { planStartupAccount } from "./startupAccount";

describe("planStartupAccount", () => {
  it("uses env credentials only without an account, setup mode with none and refuses a partial set", () => {
    expect(planStartupAccount({ hasUser: true })).toEqual({ kind: "existing" });
    expect(
      planStartupAccount({ hasUser: true, username: "a", email: "a@example.com", password: "b" }),
    ).toEqual({
      kind: "existing",
    });
    expect(
      planStartupAccount({ hasUser: false, username: "a", email: "a@example.com", password: "b" }),
    ).toEqual({ kind: "bootstrap", username: "a", email: "a@example.com", password: "b" });
    expect(planStartupAccount({ hasUser: false })).toEqual({ kind: "setup" });
    expect(planStartupAccount({ hasUser: false, username: "a" }).kind).toBe("invalid");
    expect(planStartupAccount({ hasUser: false, email: "a@example.com" }).kind).toBe("invalid");
    expect(planStartupAccount({ hasUser: false, password: "b" }).kind).toBe("invalid");
    expect(planStartupAccount({ hasUser: false, username: "a", email: "a@example.com" }).kind).toBe(
      "invalid",
    );
    expect(planStartupAccount({ hasUser: false, username: "a", password: "b" }).kind).toBe("invalid");
    expect(planStartupAccount({ hasUser: false, email: "a@example.com", password: "b" }).kind).toBe(
      "invalid",
    );
  });
});
