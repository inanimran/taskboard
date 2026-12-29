import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { StaleWriteError, type Task } from "@taskboard/client";
import { beforeEach, expect, it, vi } from "vitest";
import { queryKeys } from "../keys";
import type { CachedTask } from "./taskCaches";
import {
  beginTaskWrite,
  commitTask,
  endTaskWrite,
  noteForeignChange,
  predictTask,
  rollBackTaskWrite,
  type TaskWrite,
} from "./taskWrites";

const onServer = {
  id: "t1",
  identifier: "WEB-1",
  boardId: "b1",
  title: "Title",
  notes: "notes",
  priority: "none",
  status: "open",
  parentTaskId: null,
  labels: [],
  dependsOn: [],
  requiredBy: [],
  openDependencies: 0,
  progress: { done: 0, total: 0 },
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as Task;
const KEY = queryKeys.task("t1");
let qc: QueryClient;
const shown = () => qc.getQueryData<Task>(KEY);

function write(fields: Partial<Task>): TaskWrite {
  const started = beginTaskWrite(qc, "t1");
  predictTask(qc, started, { ...(started.before as CachedTask), ...fields });
  return started;
}
function fail(started: TaskWrite, error?: unknown) {
  rollBackTaskWrite(qc, started, error);
  endTaskWrite(qc, started, true);
}
function succeed(started: TaskWrite, answer: Task) {
  endTaskWrite(qc, started, !commitTask(qc, answer, started));
}

beforeEach(() => {
  qc = new QueryClient();
  qc.setQueryData(KEY, onServer);
});

it("ends with the server's data when overlapping writes all fail, in any order", () => {
  for (const order of [
    [0, 1, 2],
    [2, 1, 0],
    [1, 0, 2],
    [1, 2, 0],
  ]) {
    const writes = [write({ title: "A" }), write({ notes: "B" }), write({ priority: "high" })];
    for (const i of order) fail(writes[i] as TaskWrite);
    expect(shown()).toMatchObject({ title: "Title", notes: "notes", priority: "none" });
    expect(qc.getQueryState(KEY)?.isInvalidated).toBe(true);
  }
});

it("keeps a newer write's prediction when an older one fails", () => {
  const [older, newer] = [write({ title: "A" }), write({ notes: "B" })];
  fail(older);
  expect(shown()?.notes).toBe("B");
  fail(newer);
  expect(shown()).toMatchObject({ title: "Title", notes: "notes" });
});

it("keeps what one write saved when the other fails, in either order", () => {
  for (const failing of ["older", "newer"]) {
    qc.setQueryData(KEY, onServer);
    const [older, newer] = [write({ title: "A" }), write({ notes: "B" })];
    const [bad, good] = failing === "older" ? [older, newer] : [newer, older];
    const saved = failing === "older" ? { notes: "B" } : { title: "A" };
    succeed(good, { ...onServer, ...saved, updatedAt: "2026-01-02T00:00:00.000Z" });
    fail(bad);
    expect(shown()).toMatchObject({ title: "Title", notes: "notes", priority: "none", ...saved });
  }
});

it("shows the current task when the server refuses a stale write", () => {
  const current = { ...onServer, notes: "agent", updatedAt: "2026-01-02T00:00:00.000Z" };
  fail(write({ notes: "mine" }), new StaleWriteError(409, "changed", { task: current }, current));
  expect(shown()?.notes).toBe("agent");
});

it("does not let an older answer replace a change fetched while the write was in flight", () => {
  const saving = write({ title: "A" });
  noteForeignChange(qc, "t1");
  qc.setQueryData(KEY, { ...onServer, title: "A", notes: "agent", updatedAt: "2026-01-03T00:00:00.000Z" });
  succeed(saving, { ...onServer, title: "A", updatedAt: "2026-01-02T00:00:00.000Z" });
  expect(shown()).toMatchObject({ title: "A", notes: "agent" });
  expect(qc.getQueryState(KEY)?.isInvalidated).toBe(true);
});

it("refetches after a write only when its own task changed meanwhile", () => {
  for (const [changed, refetches] of [
    ["t1", true],
    ["t2", false],
    [undefined, true],
  ] as const) {
    qc.setQueryData(KEY, onServer);
    const saving = write({ title: "A" });
    noteForeignChange(qc, changed);
    succeed(saving, { ...onServer, title: "A" });
    expect(qc.getQueryState(KEY)?.isInvalidated).toBe(refetches);
  }
});

it("refetches Home only after an assignee write settles, never during its prediction", async () => {
  const homeKey = queryKeys.home();
  const homeData = {
    overdue: [],
    today: [],
    upcoming: [],
    noDate: [],
    doneToday: [],
    reminders: [],
    needsYou: [],
    assignedToYou: [],
    counts: { overdue: 0, today: 0, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 0 },
  };
  qc.setQueryData(homeKey, homeData);
  qc.setQueryData(queryKeys.settings, { personal: { timezone: "UTC" }, shared: {} });
  qc.setQueryData(queryKeys.boards(), [{ id: "b1", key: "WEB", name: "Website" }]);
  let refetches = 0;
  const stop = new QueryObserver(qc, {
    queryKey: homeKey,
    queryFn: async () => {
      refetches += 1;
      return homeData;
    },
    staleTime: Number.POSITIVE_INFINITY,
  }).subscribe(() => undefined);
  try {
    await Promise.resolve();
    const started = beginTaskWrite(qc, "t1");
    predictTask(qc, started, { ...(started.before as CachedTask), assigneeId: "u2" });
    await Promise.resolve();
    expect(refetches).toBe(0);
    expect(qc.getQueryState(homeKey)?.isInvalidated).toBe(false);
    succeed(started, { ...onServer, assigneeId: "u2" } as Task);
    await vi.waitFor(() => expect(refetches).toBe(1));
  } finally {
    stop();
  }
});
