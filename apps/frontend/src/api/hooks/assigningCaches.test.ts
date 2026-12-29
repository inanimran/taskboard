import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { BoardCards, CalendarTask, HomeTaskGroups, Task } from "@taskboard/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../client";
import { queryKeys } from "../keys";
import { openTasksQuery } from "../queries";
import { markAssignmentsSeen } from "./home";
import {
  adjustUserOpenTasks,
  type CachedTask,
  matchesCardsQuery,
  placeTask,
  removeTask,
  restoreTask,
  snapshotTask,
} from "./taskCaches";
import { beginTaskWrite, commitTask, endTaskWrite, predictTask, rollBackTaskWrite } from "./taskWrites";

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

  it("loads Home again after clearing a notice stopped its request, also when that fails", async () => {
    vi.spyOn(api.assignments, "markSeen")
      .mockResolvedValueOnce({ seen: ["n"] })
      .mockRejectedValueOnce(new Error("offline"));
    const answers: Array<(home: HomeTaskGroups) => void> = [];
    const observer = new QueryObserver<HomeTaskGroups>(qc, {
      queryKey: HOME,
      queryFn: () => new Promise((resolve) => answers.push(resolve)),
    });
    const stop = observer.subscribe(() => undefined);
    expect(answers).toHaveLength(1);

    // The page opened on the task, so the first Home request is still on its way.
    await markAssignmentsSeen(qc, ["n"]);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.(emptyHome({ today: [rowOf(task("n", { assigneeId: ME }))] }));
    await vi.waitFor(() => expect(home()?.today.map((t) => t.id)).toEqual(["n"]));

    void observer.refetch();
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    await expect(markAssignmentsSeen(qc, ["n"])).rejects.toThrow("offline");
    await vi.waitFor(() => expect(answers).toHaveLength(4));
    stop();
  });

  it("keeps reminders and questions inherited from a turned-off person when their task is edited", () => {
    const DAVE = "u4";
    qc.setQueryData(queryKeys.auth, { user: { id: ME, username: "alice", role: "owner" }, token: null });
    const users = [
      { id: ME, username: "alice", role: "owner", disabled: false },
      { id: BOB, username: "bob", role: "member", disabled: false },
      { id: DAVE, username: "dave", role: "member", disabled: true },
    ];
    qc.setQueryData(queryKeys.users, users);
    const inherited = task("i", {
      assigneeId: DAVE,
      assignee: { id: DAVE, username: "dave", disabled: true },
      createdByUserId: DAVE,
      remindedAt: NOW,
    });
    const show = () =>
      qc.setQueryData(
        HOME,
        emptyHome({
          reminders: [rowOf(inherited)],
          needsYou: [{ comment: { id: "c1", authorUserId: DAVE } as never, task: rowOf(inherited) }],
        }),
      );
    show();
    placeTask(qc, { ...inherited, title: "Renamed" }, { before: inherited, predicted: true });
    expect(home()?.reminders.map((t) => t.title)).toEqual(["Renamed"]);
    expect(home()?.needsYou.map((q) => q.task.title)).toEqual(["Renamed"]);

    // Bob wrote both, so without an assignee they wait for him and not for whoever sees the edit.
    show();
    const bobs = { ...inherited, createdByUserId: BOB, assigneeId: null, assignee: null };
    placeTask(qc, bobs, { before: inherited, predicted: true });
    expect(home()?.reminders).toEqual([]);
  });

  it("takes a task out of Next up and the No date list as soon as it no longer belongs there", () => {
    const next = queryKeys.tasks({ status: "open", assigneeId: ["me", "unassigned"], limit: 1 });
    const undated = queryKeys.tasks({ status: "open", noDate: true, limit: 100 });
    const mine = task("a", { assigneeId: ME, dueAt: null });
    qc.setQueryData(next, { tasks: [mine], total: 1 });
    qc.setQueryData(undated, { tasks: [mine], total: 1 });
    const snapshot = snapshotTask(qc, mine.id);

    placeTask(qc, { ...mine, assigneeId: BOB }, { before: mine, predicted: true });
    expect(qc.getQueryData(next)).toEqual({ tasks: [], total: 0 });
    expect(qc.getQueryData(undated)).toMatchObject({ total: 1 });
    restoreTask(snapshot, { qc });
    expect(qc.getQueryData(next)).toEqual({ tasks: [mine], total: 1 });

    placeTask(qc, { ...mine, dueAt: "2026-03-05" }, { before: mine, predicted: true });
    expect(qc.getQueryData(undated)).toEqual({ tasks: [], total: 0 });
    restoreTask(snapshot, { qc });
    expect(qc.getQueryData(undated)).toEqual({ tasks: [mine], total: 1 });
  });

  describe("with a turned-off person's open tasks cached", () => {
    const theirs = (id: string) => task(id, { assigneeId: BOB, title: `Task ${id}` });
    const listed = () => qc.getQueryData(openTasksQuery(BOB).queryKey);
    const titles = () => listed()?.tasks.map((t) => t.title);

    beforeEach(async () => {
      const tasks = ["a", "b", "c", "d"].map(theirs);
      vi.spyOn(api.tasks, "list").mockResolvedValue({ tasks, total: 4 });
      await qc.fetchQuery(openTasksQuery(BOB));
    });

    it("saves other tasks as usual", () => {
      const mine = task("m", { assigneeId: ME });
      qc.setQueryData(queryKeys.task("m"), mine);
      const write = beginTaskWrite(qc, "m");
      predictTask(qc, write, { ...mine, title: "Renamed" });
      expect(qc.getQueryData<Task>(queryKeys.task("m"))?.title).toBe("Renamed");
      expect(commitTask(qc, { ...mine, title: "Renamed" }, write)).toBe(true);
      endTaskWrite(qc, write, false);
      expect(titles()).toHaveLength(4);
    });

    it("keeps that list in step with every kind of change, and puts it back on failure", () => {
      placeTask(qc, { ...theirs("a"), title: "Renamed" }, { predicted: true });
      expect(titles()).toEqual(["Renamed", "Task b", "Task c", "Task d"]);
      placeTask(qc, { ...theirs("b"), status: "done", completedAt: NOW }, { predicted: true });
      placeTask(qc, { ...theirs("c"), assigneeId: ME }, { predicted: true });
      expect(listed()).toMatchObject({ tasks: [{ id: "a" }, { id: "d" }], total: 2 });
      const write = beginTaskWrite(qc, "d");
      removeTask(qc, theirs("d"), { predicted: true });
      expect(titles()).toEqual(["Renamed"]);
      rollBackTaskWrite(qc, write);
      endTaskWrite(qc, write, false);
      expect(titles()).toEqual(["Renamed", "Task d"]);
    });
  });

  it("saves in spite of cached data of an unknown shape, and reports that once", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const mine = task("m", { assigneeId: ME });
    qc.setQueryData(queryKeys.task("m"), mine);
    const odd = [
      ["tasks", "odd"],
      ["home", "odd"],
      ["calendar", "odd"],
      ["boards", "odd"],
    ];
    odd.push(["board", "b1", "cards", "odd"], ["task", "m", "subtasks"]);
    for (const [index, key] of odd.entries()) qc.setQueryData(key, index % 2 ? null : { odd: true });
    qc.setQueryData(["tasks", "list"], [mine]);

    const write = beginTaskWrite(qc, "m");
    predictTask(qc, write, { ...mine, title: "Renamed" });
    rollBackTaskWrite(qc, write);
    commitTask(qc, { ...mine, title: "Renamed" }, write);
    endTaskWrite(qc, write, false);
    removeTask(qc, mine);
    expect(qc.getQueryData<Task>(queryKeys.task("m"))?.title).toBe("Renamed");
    expect(report).toHaveBeenCalledTimes(odd.length + 1);
  });
});
