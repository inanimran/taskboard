import type { SubscribeStatus } from "@taskboard/client";
import { TaskboardApiError } from "@taskboard/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startEventStream } from "./eventStream";
import type { Me } from "./me";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const erin = { user: { id: "erin" }, token: null } as unknown as Me;

function start(me: () => Promise<Me>, isLost = () => false) {
  const report: Array<(status: SubscribeStatus) => void> = [];
  /** The streams that are open now, by when they started. */
  const live = new Set<number>();
  const calls = { onEvent: vi.fn(), onStatus: vi.fn(), onSession: vi.fn(), onSignedOut: vi.fn() };
  const stop = startEventStream({
    subscribe: (_listener, { onStatus }) => {
      const stream = report.push(onStatus) - 1;
      live.add(stream);
      return () => live.delete(stream);
    },
    me,
    isLost,
    ...calls,
  });
  return { report, live, stop, ...calls };
}

it("starts again for whoever signed in while the refused stream was looked into", async () => {
  const stream = start(async () => erin);
  stream.report[0]?.("open");
  stream.report[0]?.("closed");
  await vi.advanceTimersByTimeAsync(1000);
  expect(stream.onSession).toHaveBeenCalledWith(erin);
  expect(stream.onSignedOut).not.toHaveBeenCalled();
  expect(stream.report).toHaveLength(2);
  expect(stream.onEvent).not.toHaveBeenCalled();
  stream.report[1]?.("open");
  expect(stream.onEvent.mock.calls).toEqual([[{ type: "resync" }]]);
  stream.stop();
});

it("lets go of the refused stream before the next one starts, and of the current one when stopped", async () => {
  const stream = start(async () => erin);
  expect([...stream.live]).toEqual([0]);
  stream.report[0]?.("closed");
  await vi.advanceTimersByTimeAsync(1000);
  expect([...stream.live]).toEqual([1]);
  stream.stop();
  expect([...stream.live]).toEqual([]);
});

it("waits longer each time the stream is refused, and stops when asked to", async () => {
  const stream = start(async () => erin);
  for (const [refusals, wait] of [1000, 2000, 4000].entries()) {
    stream.report[refusals]?.("closed");
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(stream.report).toHaveLength(refusals + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(stream.report).toHaveLength(refusals + 2);
  }
  stream.report[3]?.("closed");
  stream.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(stream.report).toHaveLength(4);
});

it("signs out when nobody is signed in, but not when the server can't be reached", async () => {
  const out = start(async () => {
    throw new TaskboardApiError(401, "unauthorized", "Sign in");
  });
  out.report[0]?.("closed");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(out.onSignedOut).toHaveBeenCalledTimes(1);
  expect(out.report).toHaveLength(1);

  const offline = start(async () => {
    throw new TaskboardApiError(0, "network", "Failed to fetch");
  });
  offline.report[0]?.("closed");
  await vi.advanceTimersByTimeAsync(1000);
  expect(offline.onSignedOut).not.toHaveBeenCalled();
  expect(offline.report).toHaveLength(2);
  offline.stop();
});

it("ends for good once the workspace is out of reach, after saying who is signed in", async () => {
  const lost = start(
    async () => erin,
    () => true,
  );
  lost.report[0]?.("closed");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(lost.onSession).toHaveBeenCalledWith(erin);
  expect(lost.report).toHaveLength(1);
});
