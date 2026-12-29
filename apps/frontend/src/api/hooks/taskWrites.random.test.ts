import { QueryClient } from "@tanstack/react-query";
import type { BoardCards, HomeTaskGroups, Task, TaskDependencyRef } from "@taskboard/client";
import { afterAll, expect, it, vi } from "vitest";
import { queryKeys } from "../keys";
import {
  type CachedTask,
  dropDeletedTask,
  findTaskInCaches,
  placeTask,
  removeTask,
  updateDependencyNeighbors,
} from "./taskCaches";
import {
  beginTaskWrite,
  commitTask,
  endTaskWrite,
  predictDependencyNeighbors,
  predictStatus,
  predictTask,
  rollBackTaskWrite,
  type TaskWrite,
} from "./taskWrites";

const NOW = "2026-03-02T12:00:00.000Z";
const CARDS = queryKeys.boardCards("b1", { status: "all" });
const HOME = queryKeys.home();
/** Enough overlap to find rollback mistakes while keeping this file fast. */
const SEEDS = 80;

function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
type R = () => number;
const pick = <T>(r: R, list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;
const shuffle = <T>(r: R, list: T[]): T[] => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
};

const refOf = (t: Pick<Task, "id" | "identifier" | "title" | "status" | "stageId">): TaskDependencyRef => ({
  id: t.id,
  identifier: t.identifier,
  title: t.title,
  status: t.status,
  stageId: t.stageId,
});

const baseTask = (id: string, i: number): Task => ({
  id,
  title: `Task ${i}`,
  notes: `notes ${i}`,
  number: i + 1,
  boardId: "b1",
  identifier: `WEB-${i + 1}`,
  stageId: "todo",
  status: "open",
  priority: "none",
  dueAt: "2026-03-02",
  dueHasTime: false,
  remindOffset: null,
  remindAt: null,
  remindedAt: null,
  reminderSeenAt: null,
  recurrence: null,
  recurrenceDay: null,
  recurrenceClock: null,
  parentTaskId: null,
  position: (i + 1) * 1000,
  completedAt: null,
  assigneeId: null,
  assignee: null,
  assignedAt: null,
  assignedBy: null,
  assignmentSeenAt: null,
  createdBy: null,
  createdByUserId: null,
  nextTaskId: null,
  labels: [],
  dependsOn: [],
  requiredBy: [],
  openDependencies: 0,
  progress: { done: 0, total: 0 },
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-02T10:00:00.000Z",
});

function setup(tasks: Task[]) {
  const qc = new QueryClient();
  qc.setQueryData(queryKeys.settings, { personal: { timezone: "UTC" }, shared: {} });
  qc.setQueryData(queryKeys.boards(), [{ id: "b1", key: "WEB", name: "Website" }]);
  for (const t of tasks) qc.setQueryData(queryKeys.task(t.id), structuredClone(t));
  const cards = tasks.map((t) => {
    const { notes: _n, ...rest } = t;
    return { ...rest, hasNotes: true };
  });
  qc.setQueryData(CARDS, {
    boardId: "b1",
    columns: [{ stageId: "todo", tasks: cards, count: cards.length }],
  } as BoardCards);
  const homeRow = (t: Task) => ({ ...structuredClone(t), boardName: "Website", parentTitle: null });
  const open = tasks.filter((t) => t.status === "open");
  const done = tasks.filter((t) => t.status === "done");
  qc.setQueryData(HOME, {
    overdue: [],
    today: open.map(homeRow),
    upcoming: [],
    noDate: [],
    doneToday: done.map(homeRow),
    reminders: tasks.slice(0, Math.max(1, tasks.length - 1)).map(homeRow),
    needsYou: [{ comment: { id: "q1" }, task: homeRow(tasks[0] as Task) }],
    counts: { overdue: 0, today: open.length, upcoming: 0, noDate: 0, doneToday: done.length },
  } as unknown as HomeTaskGroups);
  return qc;
}

type Op =
  | { kind: "edit"; id: string; value: string }
  | { kind: "complete"; id: string }
  | { kind: "reopen"; id: string }
  | { kind: "delete"; id: string }
  | { kind: "dep"; id: string; depId: string; add: boolean };

function nextTask(qc: QueryClient, op: Op): CachedTask | undefined {
  const before = findTaskInCaches(qc, op.id);
  if (!before) return undefined;
  if (op.kind === "edit") return { ...before, title: op.value, updatedAt: NOW };
  if (op.kind === "complete") return { ...before, status: "done", completedAt: NOW, updatedAt: NOW };
  if (op.kind === "reopen") return { ...before, status: "open", completedAt: null, updatedAt: NOW };
  if (op.kind === "dep") {
    const dep = findTaskInCaches(qc, op.depId);
    if (!dep) return undefined;
    const exists = before.dependsOn.some((d) => d.id === op.depId);
    const dependsOn = op.add
      ? exists
        ? before.dependsOn
        : [...before.dependsOn, refOf(dep)]
      : before.dependsOn.filter((d) => d.id !== op.depId);
    return {
      ...before,
      dependsOn,
      openDependencies: dependsOn.filter((d) => d.status === "open").length,
    };
  }
  return undefined;
}

function applyOp(qc: QueryClient, op: Op): void {
  if (op.kind === "delete") {
    const before = findTaskInCaches(qc, op.id);
    if (before) removeTask(qc, before, { predicted: true });
    return;
  }
  const before = findTaskInCaches(qc, op.id);
  const next = nextTask(qc, op);
  if (!before || !next) return;
  placeTask(qc, next, { before, predicted: true });
  updateDependencyNeighbors(qc, next, { predicted: true });
}

function predict(qc: QueryClient, op: Op): TaskWrite {
  const write = beginTaskWrite(qc, op.id);
  const before = write.before as Task;
  if (op.kind === "delete") removeTask(qc, before, { predicted: true });
  else if (op.kind === "complete") predictStatus(qc, write, "done");
  else if (op.kind === "reopen") predictStatus(qc, write, "open");
  else {
    const next = nextTask(qc, op);
    if (next) {
      predictTask(qc, write, next);
      predictDependencyNeighbors(qc, write, next);
    }
  }
  return write;
}

const view = (
  t: Pick<Task, "id" | "title" | "status" | "dependsOn" | "requiredBy" | "openDependencies"> | undefined,
) =>
  t
    ? {
        id: t.id,
        title: t.title,
        status: t.status,
        dependsOn: [...t.dependsOn].sort((a, b) => a.id.localeCompare(b.id)),
        requiredBy: [...t.requiredBy].sort((a, b) => a.id.localeCompare(b.id)),
        openDependencies: t.openDependencies,
      }
    : null;

function state(qc: QueryClient, ids: string[]) {
  const single: Record<string, unknown> = {};
  for (const id of ids) single[id] = view(qc.getQueryData<Task>(queryKeys.task(id)));
  const cards = qc.getQueryData<BoardCards>(CARDS);
  const home = qc.getQueryData<HomeTaskGroups>(HOME);
  return {
    single,
    cards: cards?.columns.map((c) => c.tasks.map(view)),
    home: {
      today: home?.today.map(view),
      doneToday: home?.doneToday.map(view),
      reminders: home?.reminders.map(view),
      needsYou: home?.needsYou.map((q) => view(q.task)),
    },
  };
}

function initialTasks(r: R, n: number): Task[] {
  const tasks = Array.from({ length: n }, (_, i) => baseTask(`t${i + 1}`, i));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (r() < 0.35) {
        const a = tasks[i] as Task;
        const b = tasks[j] as Task;
        a.dependsOn.push(refOf(b));
        b.requiredBy.push(refOf(a));
      }
    }
  }
  for (const t of tasks) t.openDependencies = t.dependsOn.filter((d) => d.status === "open").length;
  return tasks;
}

function randomOps(r: R, tasks: Task[]): Op[] {
  const ids = tasks.map((t) => t.id);
  const count = 2 + Math.floor(r() * 4);
  const ops: Op[] = [];
  const deleted = new Set<string>();
  for (let k = 0; k < count; k++) {
    const id = pick(r, ids);
    if (deleted.has(id)) continue;
    const kind = r();
    if (kind < 0.34) ops.push({ kind: "edit", id, value: `Edit ${k}-${Math.floor(r() * 1000)}` });
    else if (kind < 0.5) ops.push({ kind: "complete", id });
    else if (kind < 0.62) ops.push({ kind: "reopen", id });
    else if (kind < 0.72) {
      if (ops.some((o) => o.id === id)) continue;
      ops.push({ kind: "delete", id });
      deleted.add(id);
    } else {
      const others = ids.filter((x) => x !== id);
      const depId = pick(r, others);
      const add = r() < 0.5;
      ops.push({ kind: "dep", id, depId, add });
    }
  }
  return ops;
}

function fail(qc: QueryClient, write: TaskWrite) {
  rollBackTaskWrite(qc, write);
  endTaskWrite(qc, write, true);
}
function succeed(qc: QueryClient, write: TaskWrite, answer: Task) {
  endTaskWrite(qc, write, !commitTask(qc, answer, write));
}
function succeedDelete(qc: QueryClient, write: TaskWrite) {
  dropDeletedTask(qc, write.before as Task, { rowsRemoved: true });
  endTaskWrite(qc, write, false);
}

afterAll(() => vi.useRealTimers());

it("leaves every cache as it started when overlapping writes all fail", () => {
  let mismatches = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
    const r = rng(seed);
    const tasks = initialTasks(r, 3 + Math.floor(r() * 2));
    const qc = setup(tasks);
    const ids = tasks.map((t) => t.id);
    const before = JSON.stringify(state(qc, ids));
    const writes = randomOps(r, tasks).map((op) => ({ op, write: predict(qc, op) }));
    for (const { write } of shuffle(r, writes)) fail(qc, write);
    if (JSON.stringify(state(qc, ids)) !== before) mismatches++;
  }
  expect(mismatches).toBe(0);
});

it("keeps only the successful writes after a mix of outcomes", () => {
  let mismatches = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
    const r = rng(seed * 7919 + 17);
    const tasks = initialTasks(r, 3 + Math.floor(r() * 2));
    const ids = tasks.map((t) => t.id);
    const ops = randomOps(r, tasks);
    if (ops.length === 0) continue;
    const outcomes = shuffle(
      r,
      ops.map((_, index) => index < Math.ceil(ops.length / 2)),
    );
    const expected = setup(tasks);
    const actual = setup(tasks);
    const writes = ops.map((op) => predict(actual, op));
    const order = shuffle(
      r,
      ops.map((_, index) => index),
    );
    for (const index of order) {
      const op = ops[index] as Op;
      const write = writes[index] as TaskWrite;
      if (!outcomes[index]) fail(actual, write);
      else {
        applyOp(expected, op);
        if (op.kind === "delete") {
          expected.removeQueries({ queryKey: queryKeys.task(op.id) });
          succeedDelete(actual, write);
        } else {
          const answer = findTaskInCaches(expected, op.id) as Task;
          succeed(actual, write, answer);
        }
      }
    }
    if (JSON.stringify(state(actual, ids)) !== JSON.stringify(state(expected, ids))) mismatches++;
  }
  expect(mismatches).toBe(0);
});
