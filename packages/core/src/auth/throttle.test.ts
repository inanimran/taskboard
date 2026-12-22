import { describe, expect, it } from "vitest";
import { LoginThrottle } from "./throttle";

const T0 = 1_700_000_000_000;
const WINDOW_MS = 15 * 60_000;

describe("LoginThrottle", () => {
  it("locks out after too many failures and unlocks when the oldest failures expire", () => {
    const throttle = new LoginThrottle({ maxAttempts: 5, windowMs: WINDOW_MS });

    for (let i = 0; i < 5; i++) {
      const now = new Date(T0 + i);
      expect(throttle.check("ip|user", now)).toEqual({ allowed: true, retryAfterMs: 0 });
      throttle.fail("ip|user", now);
    }

    const lockedAt = T0 + 10;
    expect(throttle.check("ip|user", new Date(lockedAt))).toEqual({
      allowed: false,
      retryAfterMs: WINDOW_MS - 10,
    });
    expect(throttle.check("ip|user", new Date(T0 + WINDOW_MS - 1)).allowed).toBe(false);
    expect(throttle.check("ip|user", new Date(T0 + WINDOW_MS)).allowed).toBe(true);
    expect(throttle.check("other", new Date(lockedAt)).allowed).toBe(true);
  });
});
