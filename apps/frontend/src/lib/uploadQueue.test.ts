import { TaskboardApiError, type UploadedFile } from "@taskboard/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeStorage } from "../testing";
import { failureOf, type NewUpload, type Upload, UploadQueue } from "./uploadQueue";

type Request = {
  upload: Upload;
  signal: AbortSignal;
  progress: (sent: number) => void;
  arrive: () => void;
  fail: (error: unknown) => void;
};
let requests: Request[];
let settled: string[];
let settleErrors: unknown[];
/** Holds back putting a file in its place. */
let settling: Promise<void> | null;
let isUp: boolean;
let storage: FakeStorage;

const makeQueue = () =>
  new UploadQueue({
    send: (upload, _file, { signal, onProgress }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new TaskboardApiError(0, "aborted", "Aborted")));
        requests.push({
          upload,
          signal,
          progress: (sent) => onProgress(sent, 100),
          arrive: () => resolve({} as UploadedFile),
          fail: reject,
        });
      }),
    settle: async ({ scope, taskId, place, name }) => {
      const error = settleErrors.shift();
      if (error) throw error;
      await settling;
      settled.push(`${scope} ${taskId} ${place} ${name}`);
    },
    cancelled: () => {},
    isReachable: async () => isUp,
    whenSignedIn: async () => {},
    storage,
  });
let queue: UploadQueue;

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  settled = [];
  settleErrors = [];
  settling = null;
  isUp = true;
  storage = new FakeStorage();
  queue = makeQueue();
});
afterEach(() => {
  vi.useRealTimers();
});

const chosen = (name: string, taskId = "t1", scope = "ann:w1", size = 5): NewUpload => ({
  scope,
  taskId,
  task: "WEB-1",
  place: "task",
  file: new File(["x".repeat(size)], name, { type: "text/plain" }),
});
const settle = () => vi.advanceTimersByTimeAsync(0);
const states = (of = queue) => of.all().map(({ name, state }) => `${name} ${state}`);
const refused = (status: number, code: string, details?: unknown) =>
  new TaskboardApiError(status, code, code, details);
const lost = () => refused(0, "network");

it("sends two files of one task and four in all, and goes on when one is done", async () => {
  queue.add(
    ["a", "b", "c"].map((name) => chosen(name)),
    null,
  );
  queue.add(
    ["d", "e", "f"].map((name, at) => chosen(name, `t${at + 2}`)),
    null,
  );
  await settle();
  expect(requests.map(({ upload }) => upload.name)).toEqual(["a", "b", "d", "e"]);
  requests[0]?.arrive();
  await settle();
  expect(requests.map(({ upload }) => upload.name)).toEqual(["a", "b", "d", "e", "c"]);
  expect(states()).toContain("f waiting");
});

it("puts each file where it was chosen for, whatever else is under way", async () => {
  queue.add([chosen("a", "t1", "ann:w1")], null);
  queue.add([{ ...chosen("b", "t1", "ann:w2"), place: "notes" }], null);
  await settle();
  requests[1]?.arrive();
  requests[0]?.arrive();
  await settle();
  expect(settled).toEqual(["ann:w2 t1 notes b", "ann:w1 t1 task a"]);
  expect(queue.all()).toEqual([]);
});

it("tells the refusals of the server apart", () => {
  const cases: [unknown, object][] = [
    [refused(413, "too_large", { maxBytes: 9 }), { state: "too_large", maxBytes: 9 }],
    [refused(413, "too_large"), { state: "workspace_full" }],
    // From a proxy, which knows nothing of workspaces.
    [refused(413, "unknown"), { state: "too_large" }],
    [refused(507, "storage_full"), { state: "disk_full" }],
    [refused(409, "files_off"), { state: "off" }],
    [refused(429, "busy"), { state: "busy" }],
    [refused(401, "unauthorized"), { state: "signed_out" }],
    [refused(500, "internal"), { state: "failed" }],
    [refused(403, "forbidden"), { state: "failed" }],
    [refused(502, "unknown"), { state: "offline" }],
    [lost(), { state: "offline" }],
    [new Error("bug"), { state: "failed" }],
  ];
  for (const [error, expected] of cases) expect(failureOf(error)).toEqual(expected);
});

it("does not even send a file that is too large", async () => {
  queue.add([chosen("big", "t1", "ann:w1", 20)], 10);
  await settle();
  expect(requests).toEqual([]);
  expect(queue.all()[0]).toMatchObject({ state: "too_large", maxBytes: 10 });
});

it("waits by itself while the server is busy", async () => {
  queue.add([chosen("a")], null);
  await settle();
  requests[0]?.fail(refused(429, "busy"));
  await settle();
  expect(states()).toEqual(["a waiting"]);
  await vi.advanceTimersByTimeAsync(3_100);
  expect(requests).toHaveLength(2);
  expect(requests[1]?.upload.key).toBe(requests[0]?.upload.key);
});

it("goes on when the server is back, and gives up when only the file does not get through", async () => {
  isUp = false;
  queue.add([chosen("a")], null);
  await settle();
  requests[0]?.fail(lost());
  await vi.advanceTimersByTimeAsync(8_000);
  expect(states()).toEqual(["a offline"]);
  isUp = true;
  for (let tries = 2; tries <= 3; tries += 1) {
    await vi.advanceTimersByTimeAsync(20_000);
    expect(requests).toHaveLength(tries);
    requests.at(-1)?.fail(lost());
  }
  await vi.advanceTimersByTimeAsync(20_000);
  expect(states()).toEqual(["a failed"]);
  queue.retry(queue.all()[0]?.id ?? "");
  await settle();
  expect(new Set(requests.map(({ upload }) => upload.key)).size).toBe(1);
  requests.at(-1)?.arrive();
  await settle();
  expect(settled).toHaveLength(1);
});

it("does not send a file again whose link could not be saved yet", async () => {
  settleErrors = [lost()];
  queue.add([chosen("a")], null);
  await settle();
  requests[0]?.arrive();
  await settle();
  expect(states()).toEqual(["a finishing"]);
  await vi.advanceTimersByTimeAsync(2_100);
  expect([requests.length, settled.length, queue.all().length]).toEqual([1, 1, 0]);
});

it("stops everything of one account or workspace, and nothing else", async () => {
  queue.add([chosen("a", "t1", "ann:w1"), chosen("b", "t2", "ann:w2"), chosen("c", "t3", "anna:w1")], null);
  await settle();
  queue.clear("ann:w1");
  expect(states()).toEqual(["b uploading", "c uploading"]);
  queue.clear("ann");
  requests[0]?.arrive();
  await settle();
  expect(requests.map(({ signal }) => signal.aborted)).toEqual([true, true, false]);
  expect(states()).toEqual(["c uploading"]);
  expect(settled).toEqual([]);
});

it("says after a reload what was cut off, and takes the file again", async () => {
  queue.add([chosen("a"), chosen("big", "t1", "ann:w1", 20)], 10);
  await settle();
  const { key } = queue.all()[0] ?? {};
  const after = makeQueue();
  expect(states(after)).toEqual(["a interrupted"]);
  const { id } = after.all()[0] ?? { id: "" };
  after.replace(id, new File(["other"], "b.txt"), null);
  expect(after.all()[0]?.key).not.toBe(key);
  after.remove(id);
  expect(makeQueue().all()).toEqual([]);

  // The same file once more: had it arrived after all, the server tells by the key.
  queue.setAnchor(queue.all()[0]?.id ?? "", { at: 1, before: "", after: "" });
  const again = makeQueue();
  again.replace(again.all()[0]?.id ?? "", chosen("a").file, null);
  expect(again.all()[0]?.key).toBe(key);
});

it("calls a file finished only when it is in its place, not when it was cancelled on the way there", async () => {
  const finished: string[] = [];
  queue.onFinished(({ name }) => finished.push(name));
  settleErrors = [lost(), lost()];
  queue.add([chosen("a"), chosen("b")], null);
  await settle();
  for (const { arrive } of requests) arrive();
  await settle();
  queue.remove(queue.all()[0]?.id ?? "");
  await vi.advanceTimersByTimeAsync(2_100);
  expect([finished, queue.all()]).toEqual([["b"], []]);

  let end = () => {};
  settling = new Promise((resolve) => {
    end = resolve;
  });
  queue.add([chosen("c")], null);
  await settle();
  requests.at(-1)?.arrive();
  await settle();
  queue.remove(queue.all()[0]?.id ?? "");
  end();
  await settle();
  expect(finished).toEqual(["b"]);
});

it("tells how much is sent without touching the list, and still knows after a reload what only lacks its link", async () => {
  queue.add([chosen("a")], null);
  await settle();
  const before = queue.all();
  requests[0]?.progress(40);
  expect(queue.sentOf(before[0]?.id ?? "")).toBe(0.4);
  expect(queue.all()).toBe(before);
  settleErrors = [refused(403, "forbidden")];
  requests[0]?.arrive();
  await settle();
  const after = makeQueue();
  expect(states(after)).toEqual(["a failed"]);
  after.retry(after.all()[0]?.id ?? "");
  await settle();
  expect([requests.length, settled.length, after.all().length]).toEqual([1, 1, 0]);
});
