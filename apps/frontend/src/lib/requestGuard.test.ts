import { describe, expect, it } from "vitest";
import { createRequestGuard } from "./requestGuard";

describe("request guard", () => {
  it("blocks a second submit synchronously until the first request ends", async () => {
    const guard = createRequestGuard();
    let release: (() => void) | undefined;
    const started: string[] = [];
    const shown: string[] = [];
    const submit = async (value: string) => {
      const claim = guard.begin();
      if (!claim) return;
      started.push(value);
      try {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        if (claim.current()) shown.push(value);
      } finally {
        claim.end();
      }
    };

    const first = submit("first");
    const second = submit("second");
    expect(started).toEqual(["first"]);
    await second;
    release?.();
    await first;
    expect(shown).toEqual(["first"]);

    // The slot is free again after the first request finishes.
    const third = submit("third");
    expect(started).toEqual(["first", "third"]);
    release?.();
    await third;
    expect(shown).toEqual(["first", "third"]);
  });

  it("drops old answers after cancel and only keeps the newest latest request", () => {
    const guard = createRequestGuard();
    const first = guard.begin();
    expect(first).not.toBeNull();
    expect(first?.current()).toBe(true);
    guard.cancel();
    expect(first?.current()).toBe(false);

    const second = guard.begin();
    expect(second?.current()).toBe(true);
    const latest = guard.beginLatest();
    expect(second?.current()).toBe(false);
    expect(latest.current()).toBe(true);
    latest.end();
    expect(guard.begin()).not.toBeNull();
    expect(latest.current()).toBe(false);
  });

  it("does not let an old claim's end free a newer running claim", () => {
    const guard = createRequestGuard();
    const first = guard.begin();
    expect(first).not.toBeNull();
    first?.end();
    const second = guard.begin();
    expect(second).not.toBeNull();
    // An old claim ending late must not release the newer claim's slot.
    first?.end();
    expect(guard.begin()).toBeNull();
    second?.end();
    expect(guard.begin()).not.toBeNull();
  });
});
