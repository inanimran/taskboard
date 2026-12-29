import { QueryClient } from "@tanstack/react-query";
import type { BoardCards, BoardCardsQuery, HomeTaskGroups, Task } from "@taskboard/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../keys";
import { type CachedTask, matchesCardsQuery, placeTask, restoreTask, snapshotTask } from "./taskCaches";

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id,
  title: id,
  notes: "real notes",
  number: 1,
  boardId: "b1",
  identifier: `WEB-${id}`,
  stageId: "todo",
  status: "open",
  priority: "none",
  dueAt: null,
  dueHasTime: false,
  remindOffset: null,
  remindAt: null,
  remindedAt: null,
  reminderSeenAt: null,
  recurrence: null,
  recurrenceDay: null,
  recurrenceClock: null,
  parentTaskId: null,
  position: 1000,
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
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...fields,
});
const card = (id: string, fields: Partial<Task> = {}): CachedTask => {
  const { notes, ...rest } = task(id, fields);
  return { ...rest, hasNotes: Boolean(notes) };
};

const OPEN = queryKeys.boardCards("b1", { status: "open" });
const HOME = queryKeys.home();
let qc: QueryClient;

function setCards(todo: CachedTask[], doing: CachedTask[] = []) {
  const column = (stageId: string, tasks: CachedTask[]) => ({ stageId, tasks, count: tasks.length });
  qc.setQueryData(OPEN, { boardId: "b1", columns: [column("todo", todo), column("doing", doing)] });
}
const columns = () =>
  qc.getQueryData<BoardCards>(OPEN)?.columns.map((c) => [c.count, ...c.tasks.map((t) => t.id)]);

const NOW = "2026-03-02T12:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  qc = new QueryClient();
  qc.setQueryData(queryKeys.settings, { personal: { timezone: "UTC" }, shared: {} });
  qc.setQueryData(queryKeys.boards(), [{ id: "b1", key: "WEB", name: "Website" }]);
  return () => vi.useRealTimers();
});

describe("placeTask", () => {
  it("moves a card to its new column by position and never gives cards notes", () => {
    setCards([card("a"), card("b", { position: 2000 })], [card("c", { stageId: "doing", position: 3000 })]);
    placeTask(qc, task("a", { stageId: "doing", position: 2000 }));
    expect(columns()).toEqual([
      [1, "b"],
      [2, "a", "c"],
    ]);
    const moved = qc.getQueryData<BoardCards>(OPEN)?.columns[1]?.tasks[0];
    expect(moved).toMatchObject({ hasNotes: true });
    expect(moved).not.toHaveProperty("notes");
  });

  it("removes a card its filter no longer matches", () => {
    setCards([card("a"), card("b", { position: 2000 })]);
    placeTask(qc, task("a", { status: "done", completedAt: NOW }));
    expect(columns()).toEqual([[1, "b"], [0]]);
  });

  it("keeps a query stale that another client's change made stale", () => {
    setCards([card("a")]);
    void qc.invalidateQueries({ queryKey: OPEN });
    placeTask(qc, task("a", { priority: "high" }));
    expect(qc.getQueryState(OPEN)?.isInvalidated).toBe(true);
  });

  it("orders Home tasks by local day, all-day first, then instant", () => {
    const timed = card("timed", { dueAt: "2026-12-29T02:00:00.000Z" });
    const allDay = task("all-day", { dueAt: "2026-12-29" });
    const home = (tasks: CachedTask[], tz: string) => {
      qc.setQueryData(queryKeys.settings, { personal: { timezone: tz }, shared: {} });
      qc.setQueryData(HOME, {
        overdue: tasks,
        today: [],
        upcoming: [],
        noDate: [],
        doneToday: [],
        counts: { overdue: tasks.length, today: 0, upcoming: 0, noDate: 0, doneToday: 0 },
      });
    };
    const titles = () => qc.getQueryData<HomeTaskGroups>(HOME)?.overdue.map((t) => t.title);

    // 02:00 UTC on the 29th is still the 28th in New York, so the timed task comes first.
    vi.setSystemTime(new Date("2026-12-30T12:00:00.000Z"));
    home([timed], "America/New_York");
    placeTask(qc, allDay);
    expect(titles()).toEqual(["timed", "all-day"]);

    // In Auckland both are on the 29th: the all-day task comes first.
    vi.setSystemTime(new Date("2026-12-29T12:00:00.000Z"));
    home([timed], "Pacific/Auckland");
    placeTask(qc, allDay);
    expect(titles()).toEqual(["all-day", "timed"]);
  });

  it("keeps the totals of a capped Home group right for a task it doesn't show", () => {
    const at = (day: number) => ({ createdAt: `2026-02-${String(day).padStart(2, "0")}T00:00:00.000Z` });
    const shown = Array.from({ length: 20 }, (_, i) => card(`n${i}`, at(28 - i)));
    const counts = { overdue: 0, today: 0, upcoming: 0, noDate: 25, doneToday: 0 };
    qc.setQueryData(HOME, { overdue: [], today: [], upcoming: [], noDate: shown, doneToday: [], counts });
    const home = () => qc.getQueryData<HomeTaskGroups>(HOME);

    const hidden = task("old");
    placeTask(qc, { ...hidden, priority: "high" }, { before: hidden });
    expect(home()?.noDate).toHaveLength(20);
    expect(home()?.counts.noDate).toBe(25);

    placeTask(qc, { ...hidden, status: "done", completedAt: NOW }, { before: hidden });
    expect(home()?.counts).toMatchObject({ noDate: 24, doneToday: 1 });
    expect(home()?.doneToday[0]).toMatchObject({ id: "old", boardName: "Website" });
  });
});

it("rolls one task back without touching others changed since", () => {
  setCards([card("a"), card("b", { position: 2000 })]);
  const before = snapshotTask(qc, "a");
  placeTask(qc, task("a", { stageId: "doing" }), { predicted: true });
  placeTask(qc, task("b", { position: 2000, title: "renamed" }));
  restoreTask(before);
  expect(columns()).toEqual([[2, "a", "b"], [0]]);
  expect(qc.getQueryData<BoardCards>(OPEN)?.columns[0]?.tasks[1]?.title).toBe("renamed");
});

it("matchesCardsQuery leaves text that may be in the notes to the server", () => {
  const matches = (query: BoardCardsQuery) =>
    matchesCardsQuery(query, card("Fix login", { dueAt: "2026-03-05" }), "UTC");
  expect(matches({ q: "LOGIN" })).toBe(true);
  expect(matches({ q: "invoice" })).toBeUndefined();
  expect(matches({ q: "invoice", priority: "high" })).toBe(false);
  expect(matches({ dueFrom: "2026-03-05", dueTo: "2026-03-05" })).toBe(true);
  expect(matches({ dueTo: "2026-03-04" })).toBe(false);
});
