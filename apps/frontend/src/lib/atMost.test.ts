import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { atMost } from "./atMost";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("starts the next one when one ends, fails or never ends", async () => {
  const run = atMost(2, 1000);
  const started: number[] = [];
  const ends: ((isFine: boolean) => void)[] = [];
  const all = [0, 1, 2, 3, 4].map((at) =>
    run(() => {
      started.push(at);
      return new Promise<void>((resolve, reject) => {
        ends[at] = (isFine) => (isFine ? resolve() : reject(new Error("no")));
      });
    }).catch(() => {}),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(started).toEqual([0, 1]);
  ends[0]?.(true);
  await vi.advanceTimersByTimeAsync(0);
  ends[2]?.(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(started).toEqual([0, 1, 2, 3]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(started).toEqual([0, 1, 2, 3, 4]);
  for (const end of ends) end(true);
  await Promise.all(all);
});
