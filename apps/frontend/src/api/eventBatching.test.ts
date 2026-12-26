import { describe, expect, it } from "vitest";
import { eventFlushDelay } from "./eventBatching";

describe("eventFlushDelay", () => {
  it("coalesces for 100 ms after an idle period", () => {
    expect(eventFlushDelay(10_000, null)).toBe(100);
    expect(eventFlushDelay(10_000, 8_999)).toBe(100);
    expect(eventFlushDelay(10_000, 9_000)).toBe(100);
  });

  it("waits until 1 s after the last refresh during a burst", () => {
    expect(eventFlushDelay(10_000, 9_950)).toBe(950);
    expect(eventFlushDelay(10_000, 9_900)).toBe(900);
    expect(eventFlushDelay(10_000, 9_500)).toBe(500);
    expect(eventFlushDelay(10_000, 9_100)).toBe(100);
    expect(eventFlushDelay(10_000, 9_300)).toBe(300);
  });
});
