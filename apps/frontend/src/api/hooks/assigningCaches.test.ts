import { QueryClient } from "@tanstack/react-query";
import type { BoardCards, CalendarTask, HomeTaskGroups, Task } from "@taskboard/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../client";
import { queryKeys } from "../keys";
import { markAssignmentsSeen } from "./home";
import {
  adjustUserOpenTasks,
  type CachedTask,
  matchesCardsQuery,
  placeTask,
  restoreTask,
  snapshotTask,
} from "./taskCaches";

const NOW = "2026-03-02T12:00:00.000Z";
const ME = "u1";
const BOB = "u2";

const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id,
  title: id,
  notes: "notes",
  number: 1,
  boardId: "b1",
  identifier: `WEB-${id}`,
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
  createdAt: "2026-03-01T00:00:00.000Z",
  updatedAt: "2026-03-02T10:00:00.000Z",
  ...fields,
});

const rowOf = (t: Task) =>
  ({
    ...t,
    boardName: "Website",
    parentTitle: t.parentTaskId ? "Parent" : null,
  }) as unknown as HomeTaskGroups["today"][number];

const cardOf = (t: Task): CachedTask => {
  const { notes, ...rest } = t;
  return { ...rest, hasNotes: Boolean(notes) };
};

const CARDS_ME = queryKeys.boardCards("b1", {
  status: "open",
  includeSubtasks: true,
  assigneeId: ["me"],
});
const CAL_QUERY = { from: "2026-03-02", to: "2026-03-02", assigneeId: ["me", "unassigned"] };
const CAL = queryKeys.calendar(CAL_QUERY);
const HOME = queryKeys.home();
const SUBTASKS = queryKeys.taskSubtasks("p");

let qc: QueryClient;

const emptyHome = (fields: Partial<HomeTaskGroups> = {}): HomeTaskGroups => ({
  overdue: [],
  today: [],
  upcoming: [],
  noDate: [],
  doneToday: [],
  reminders: [],
  assignedToYou: [],
  needsYou: [],
  counts: { overdue: 0, today: 0, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 0 },
  ...fields,
});

function setup() {
  qc = new QueryClient();
  qc.setQueryData(queryKeys.settings, { personal: { timezone: "UTC" }, shared: {} });
  qc.setQueryData(queryKeys.boards(), [{ id: "b1", key: "WEB", name: "Website" }]);
  qc.setQueryData(queryKeys.auth, {
    user: {
      id: ME,
      username: "alice",
      email: "a@example.com",
      role: "member",
      disabledAt: null,
      createdAt: NOW,
      lastActivityAt: null,
    },
    token: null,
  });
  qc.setQueryData(queryKeys.users, [
    { id: ME, username: "alice", disabled: false },
    { id: BOB, username: "bob", disabled: false },
  ]);
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  setup();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const home = () => qc.getQueryData<HomeTaskGroups>(HOME);
const cards = () => qc.getQueryData<BoardCards>(CARDS_ME);
const calendar = () => qc.getQueryData<CalendarTask[]>(CAL);
const subtasks = () => qc.getQueryData<Task[]>(SUBTASKS);

function storeEverything(t: Task, homeFields: Partial<HomeTaskGroups> = {}) {
  qc.setQueryData(queryKeys.task(t.id), t);
  qc.setQueryData(CARDS_ME, {
    boardId: "b1",
    columns: [{ stageId: "todo", name: "Todo", color: null, tasks: [cardOf(t) as never], count: 1 }],
  });
  const { notes: _notes, ...card } = t;
  qc.setQueryData(CAL, [{ ...card, hasNotes: true, day: "2026-03-02", at: null } as CalendarTask]);
  qc.setQueryData(SUBTASKS, [t]);
  qc.setQueryData(
    HOME,
    emptyHome({
      today: [rowOf(t)],
      counts: { overdue: 0, today: 1, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 0 },
      ...homeFields,
    }),
  );
}

describe("assignment caches", () => {
  it("takes a task given away off Home, the filtered board and calendar, and restores it all", () => {
    const mine = task("a", {
      parentTaskId: "p",
      assigneeId: ME,
      assignee: { id: ME, username: "alice", disabled: false },
      assignedAt: NOW,
      assignedBy: "bob",
      remindedAt: NOW,
    });
    storeEverything(mine, {
      reminders: [rowOf(mine)],
      needsYou: [{ comment: { id: "c1" } as never, task: rowOf(mine) }],
      assignedToYou: [rowOf(mine)],
      counts: { overdue: 0, today: 1, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 1 },
    });
    const snapshot = snapshotTask(qc, mine.id);
    const givenAway = task(mine.id, {
      ...mine,
      assigneeId: BOB,
      assignee: { id: BOB, username: "bob", disabled: false },
      assignedAt: NOW,
      assignedBy: "alice",
      assignmentSeenAt: null,
    });
    placeTask(qc, givenAway, { before: mine, predicted: true });

    expect(home()?.today).toEqual([]);
    expect(home()?.assignedToYou).toEqual([]);
    expect(home()?.reminders).toEqual([]);
    expect(home()?.needsYou).toEqual([]);
    expect(home()?.counts).toMatchObject({ today: 0, assignedToYou: 0 });
    expect(cards()?.columns[0]?.tasks).toEqual([]);
    expect(cards()?.columns[0]?.count).toBe(0);
    expect(calendar()).toEqual([]);
    expect(qc.getQueryData<Task>(queryKeys.task("a"))?.assignee?.username).toBe("bob");
    expect(subtasks()?.[0]?.assignee?.username).toBe("bob");

    restoreTask(snapshot, { qc });
    expect(home()?.today.map((t) => t.id)).toEqual(["a"]);
    expect(home()?.assignedToYou.map((t) => t.id)).toEqual(["a"]);
    expect(home()?.reminders.map((t) => t.id)).toEqual(["a"]);
    expect(home()?.needsYou.map((q) => q.task.id)).toEqual(["a"]);
    expect(home()?.counts).toMatchObject({ today: 1, assignedToYou: 1 });
    expect(cards()?.columns[0]?.tasks.map((t) => t.id)).toEqual(["a"]);
    expect(calendar()?.map((t) => t.id)).toEqual(["a"]);
    expect(qc.getQueryData<Task>(queryKeys.task("a"))?.assignee?.username).toBe("alice");
    expect(subtasks()?.[0]?.assignee?.username).toBe("alice");
  });

  it("brings a task assigned to me into Home and filtered views, and takes it back on failure", () => {
    const theirs = task("b", {
      parentTaskId: "p",
      assigneeId: BOB,
      assignee: { id: BOB, username: "bob", disabled: false },
    });
    qc.setQueryData(queryKeys.task("b"), theirs);
    qc.setQueryData(HOME, emptyHome());
    qc.setQueryData(CARDS_ME, {
      boardId: "b1",
      columns: [{ stageId: "todo", name: "Todo", color: null, tasks: [], count: 0 }],
    });
    qc.setQueryData(CAL, []);
    qc.setQueryData(SUBTASKS, []);
    const snapshot = snapshotTask(qc, theirs.id);
    const mine = task("b", {
      ...theirs,
      assigneeId: ME,
      assignee: { id: ME, username: "alice", disabled: false },
      assignedAt: NOW,
      assignedBy: "alice",
      assignmentSeenAt: NOW,
    });
    placeTask(qc, mine, { before: theirs, predicted: true });

    expect(home()?.today.map((t) => t.id)).toEqual(["b"]);
    expect(home()?.assignedToYou).toEqual([]);
    expect(home()?.counts.today).toBe(1);
    expect(cards()?.columns[0]?.tasks.map((t) => t.id)).toEqual(["b"]);
    expect(calendar()?.map((t) => t.id)).toEqual(["b"]);
    expect(subtasks()?.map((t) => t.id)).toEqual(["b"]);
    expect(qc.getQueryData<Task>(queryKeys.task("b"))?.assigneeId).toBe(ME);

    restoreTask(snapshot, { qc });
    expect(home()?.today).toEqual([]);
    expect(home()?.counts.today).toBe(0);
    expect(cards()?.columns[0]?.tasks).toEqual([]);
    expect(calendar()).toEqual([]);
    expect(subtasks()).toEqual([]);
    expect(qc.getQueryData<Task>(queryKeys.task("b"))?.assigneeId).toBe(BOB);
  });

  it("matches card assignee filters by me, unassigned and ids", () => {
    const unassigned = cardOf(task("u"));
    const mine = cardOf(task("m", { assigneeId: ME }));
    expect(matchesCardsQuery({ assigneeId: ["unassigned"] }, unassigned, "UTC", ME)).toBe(true);
    expect(matchesCardsQuery({ assigneeId: ["unassigned"] }, mine, "UTC", ME)).toBe(false);
    expect(matchesCardsQuery({ assigneeId: ["me"] }, mine, "UTC", ME)).toBe(true);
    expect(matchesCardsQuery({ assigneeId: ["me"] }, mine, "UTC", undefined)).toBeUndefined();
    expect(matchesCardsQuery({ assigneeId: ["me", "unassigned"] }, unassigned, "UTC")).toBe(true);
    expect(matchesCardsQuery({ assigneeId: ["u9"] }, mine, "UTC", ME)).toBe(false);
  });

  it("puts an undated subtask assigned to me on Home's No date and gives it away again", () => {
    const sub = task("u1", {
      parentTaskId: "p",
      dueAt: null,
      assigneeId: ME,
      assignee: { id: ME, username: "alice", disabled: false },
      assignmentSeenAt: NOW,
    });
    qc.setQueryData(queryKeys.task(sub.id), sub);
    qc.setQueryData(HOME, emptyHome());
    placeTask(qc, sub, { predicted: true });
    expect(home()?.noDate.map((t) => t.id)).toEqual(["u1"]);
    expect(home()?.counts.noDate).toBe(1);

    const givenAway = task("u1", {
      ...sub,
      assigneeId: BOB,
      assignee: { id: BOB, username: "bob", disabled: false },
    });
    placeTask(qc, givenAway, { before: sub, predicted: true });
    expect(home()?.noDate).toEqual([]);
    expect(home()?.counts.noDate).toBe(0);
  });

  it("keeps the admin people list's open task counts in step", () => {
    qc.setQueryData(queryKeys.users, [
      { id: ME, username: "alice", disabled: false, openTasks: 1 },
      { id: BOB, username: "bob", disabled: false, openTasks: 0 },
    ]);
    const open = (assigneeId: string | null, status: Task["status"] = "open") =>
      task("x", { assigneeId, status });
    adjustUserOpenTasks(qc, open(ME), open(BOB));
    expect(qc.getQueryData<{ openTasks?: number }[]>(queryKeys.users)?.map((u) => u.openTasks)).toEqual([
      0, 1,
    ]);
    adjustUserOpenTasks(qc, open(BOB), open(BOB, "done"));
    expect(qc.getQueryData<{ openTasks?: number }[]>(queryKeys.users)?.map((u) => u.openTasks)).toEqual([
      0, 0,
    ]);
    adjustUserOpenTasks(qc, null, open(null));
    expect(qc.getQueryData<{ openTasks?: number }[]>(queryKeys.users)?.map((u) => u.openTasks)).toEqual([
      0, 0,
    ]);
  });

  it("clears an assignment notice at once and restores it when the server refuses", async () => {
    const notice = task("n", {
      assigneeId: ME,
      assignee: { id: ME, username: "alice", disabled: false },
      assignedAt: NOW,
      assignedBy: "bob",
      assignmentSeenAt: null,
    });
    qc.setQueryData(queryKeys.task("n"), notice);
    qc.setQueryData(
      HOME,
      emptyHome({
        today: [rowOf(notice)],
        assignedToYou: [rowOf(notice)],
        counts: { overdue: 0, today: 1, upcoming: 0, noDate: 0, doneToday: 0, assignedToYou: 1 },
      }),
    );
    const markSeen = vi.spyOn(api.assignments, "markSeen");
    markSeen.mockRejectedValueOnce(new Error("offline"));
    await expect(markAssignmentsSeen(qc, ["n"])).rejects.toThrow("offline");
    expect(home()?.assignedToYou.map((t) => t.id)).toEqual(["n"]);
    expect(home()?.counts.assignedToYou).toBe(1);
    expect(qc.getQueryData<Task>(queryKeys.task("n"))?.assignmentSeenAt).toBeNull();

    markSeen.mockResolvedValueOnce({ seen: ["n"] });
    await markAssignmentsSeen(qc, ["n"]);
    expect(home()?.assignedToYou).toEqual([]);
    expect(home()?.counts.assignedToYou).toBe(0);
    expect(home()?.today.map((t) => t.id)).toEqual(["n"]);
    expect(qc.getQueryData<Task>(queryKeys.task("n"))?.assignmentSeenAt).toBe(NOW);
  });
});
