import { createClient, type TaskboardEvent } from "@taskboard/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("reconnects after the server drops the live updates, waiting longer after each failure", async () => {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const connect = async () =>
    new Response(new ReadableStream<Uint8Array>({ start: (controller) => void streams.push(controller) }));
  const fetch = vi.fn<typeof globalThis.fetch>(connect);
  const events: TaskboardEvent[] = [];
  const statuses: string[] = [];
  const client = createClient({ baseUrl: "http://taskboard.test", clientId: "tab-1", fetch });
  const stop = client.subscribe((event) => events.push(event), {
    onStatus: (status) => statuses.push(status),
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(statuses).toEqual(["open"]);

  fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  streams[0]?.close();
  await vi.advanceTimersByTimeAsync(999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1999);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(statuses).toEqual(["open", "reconnecting", "reconnecting", "open"]);

  // Changes made in between were missed, so the page is told to load everything again.
  expect(events).toEqual([{ type: "resync" }]);
  const change = { entity: "task", action: "updated", id: "t1" };
  streams[1]?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(change)}\n\n`));
  await vi.advanceTimersByTimeAsync(0);
  expect(events[1]).toEqual(change);

  stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(3);
});
