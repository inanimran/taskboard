import { QueryClient } from "@tanstack/react-query";
import type { BoardCards, HomeTaskGroups, Task } from "@taskboard/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryKeys } from "../keys";
import { removeTask } from "./taskCaches";
import {
  beginTaskWrite,
  commitTask,
  endTaskWrite,
  noteForeignChange,
  predictDependencyNeighbors,
  predictStatus,
  predictTask,
  rollBackTaskWrite,
  type TaskWrite,
} from "./taskWrites";

const NOW = "2026-03-02T12:00:00.000Z";
const HOME = queryKeys.home();
let qc: QueryClient;

const ref = (id: string, identifier: string, title: string, status: Task["status"] = "open") => ({
  id,
  identifier,
  title,
  status,
  stageId: "todo",
});

const task = (id: string, fields: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    notes: "notes",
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
    nextTaskId: null,
    labels: [],
    dependsOn: [],
    requiredBy: [],
    openDependencies: 0,
    progress: { done: 0, total: 0 },
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-02T10:00:00.000Z",
    ...fields,
  }) as Task;

const homeRow = (t: Task) =>
  ({ ...t, boardName: "Website", parentTitle: null }) as unknown as HomeTaskGroups["today"][number];

const setHome = (
  today: Task[],
  reminders: Task[],
  questions: Array<{ comment: { id: string }; task: Task }> = [],
) => {
  qc.setQueryData(HOME, {
    overdue: [],
    today: today.map(homeRow),
    upcoming: [],
    noDate: [],
    doneToday: [],
    reminders: reminders.map(homeRow),
    needsYou: questions.map(({ comment, task: row }) => ({ comment, task: homeRow(row) })),
    counts: { overdue: 0, today: today.length, upcoming: 0, noDate: 0, doneToday: 0 },
  } as unknown as HomeTaskGroups);
};

const home = () => qc.getQueryData<HomeTaskGroups>(HOME);
const single = (id: string) => qc.getQueryData<Task>(queryKeys.task(id));

function setup(extraToday: Task[] = [], extraQuestions: Task[] = []) {
  const main = task("t1", {
    title: "Main",
    dueAt: "2026-03-02",
    dependsOn: [ref("n1", "WEB-2", "Neighbor 1")],
    requiredBy: [ref("n2", "WEB-3", "Neighbor 2")],
    openDependencies: 1,
  });
  const neighbor1 = task("n1", {
    identifier: "WEB-2",
    title: "Neighbor 1",
    requiredBy: [ref("t1", "WEB-1", "Main")],
  });
  const neighbor2 = task("n2", {
    identifier: "WEB-3",
    title: "Neighbor 2",
    dependsOn: [ref("t1", "WEB-1", "Main")],
    openDependencies: 1,
  });
  qc.setQueryData(queryKeys.settings, { personal: { timezone: "UTC" }, shared: {} });
  qc.setQueryData(queryKeys.boards(), [{ id: "b1", key: "WEB", name: "Website" }]);
  qc.setQueryData(queryKeys.task("t1"), main);
  qc.setQueryData(queryKeys.task("n1"), neighbor1);
  qc.setQueryData(queryKeys.task("n2"), neighbor2);
  setHome(
    [...extraToday, main],
    [task("o-rem", { title: "Other reminder" }), main],
    [
      ...extraQuestions.map((t) => ({ comment: { id: t.id }, task: t })),
      { comment: { id: "q1" }, task: main },
    ],
  );
  return { main, neighbor1, neighbor2 };
}

function fail(write: TaskWrite) {
  rollBackTaskWrite(qc, write);
  endTaskWrite(qc, write, true);
}
function succeed(write: TaskWrite, answer: Task) {
  endTaskWrite(qc, write, !commitTask(qc, answer, write));
}
const setupEdit = (write: TaskWrite, fields: Partial<Task>): Task => {
  const predicted = { ...(write.before as Task), ...fields, updatedAt: NOW };
  predictTask(qc, write, predicted);
  predictDependencyNeighbors(qc, write, predicted);
  return predicted;
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  qc = new QueryClient();
});

afterEach(() => {
  vi.useRealTimers();
});

it("rolls back a failed completion in Home attention and dependency neighbors", () => {
  setup();
  const write = beginTaskWrite(qc, "t1");
  predictStatus(qc, write, "done");

  expect(home()?.doneToday[0]?.id).toBe("t1");
  expect(home()?.today).toHaveLength(0);
  expect(home()?.reminders.at(-1)?.status).toBe("done");
  expect(home()?.needsYou.at(-1)?.task.status).toBe("done");
  expect(single("n1")?.requiredBy[0]?.status).toBe("done");
  expect(single("n2")?.dependsOn[0]?.status).toBe("done");
  expect(single("n2")?.openDependencies).toBe(0);

  fail(write);

  expect(home()?.today[0]?.id).toBe("t1");
  expect(home()?.today[0]?.status).toBe("open");
  expect(home()?.doneToday).toHaveLength(0);
  expect(home()?.counts).toMatchObject({ today: 1, doneToday: 0 });
  expect(home()?.reminders.at(-1)).toMatchObject({ id: "t1", status: "open", title: "Main" });
  expect(home()?.needsYou.at(-1)?.task).toMatchObject({ id: "t1", status: "open", title: "Main" });
  expect(single("t1")?.status).toBe("open");
  expect(single("n1")?.requiredBy[0]).toMatchObject({ id: "t1", status: "open", title: "Main" });
  expect(single("n2")?.dependsOn[0]).toMatchObject({ id: "t1", status: "open", title: "Main" });
  expect(single("n2")?.openDependencies).toBe(1);
});

it("rolls back a failed edit in Home attention and dependency neighbors", () => {
  setup();
  const write = beginTaskWrite(qc, "t1");
  setupEdit(write, { title: "Edited" });

  expect(home()?.today[0]?.title).toBe("Edited");
  expect(home()?.reminders.at(-1)?.title).toBe("Edited");
  expect(home()?.needsYou.at(-1)?.task.title).toBe("Edited");
  expect(single("n1")?.requiredBy[0]?.title).toBe("Edited");
  expect(single("n2")?.dependsOn[0]?.title).toBe("Edited");

  fail(write);

  expect(home()?.today[0]?.title).toBe("Main");
  expect(home()?.reminders.at(-1)?.title).toBe("Main");
  expect(home()?.needsYou.at(-1)?.task.title).toBe("Main");
  expect(single("t1")?.title).toBe("Main");
  expect(single("n1")?.requiredBy[0]?.title).toBe("Main");
  expect(single("n2")?.dependsOn[0]?.title).toBe("Main");
});

it("rolls back a failed delete, putting removed entries back in place", () => {
  setup(
    [task("o1", { title: "Other today", dueAt: "2026-03-02" })],
    [task("o2", { title: "Other question" })],
  );
  const write = beginTaskWrite(qc, "t1");
  removeTask(qc, write.before as Task, { predicted: true });

  expect(home()?.today.map((row) => row.id)).toEqual(["o1"]);
  expect(home()?.reminders.map((row) => row.id)).toEqual(["o-rem"]);
  expect(home()?.needsYou.map((row) => row.task.id)).toEqual(["o2"]);
  expect(home()?.counts.today).toBe(1);

  fail(write);

  expect(home()?.today.map((row) => row.id)).toEqual(["o1", "t1"]);
  expect(home()?.reminders.map((row) => row.id)).toEqual(["o-rem", "t1"]);
  expect(home()?.needsYou.map((row) => row.task.id)).toEqual(["o2", "t1"]);
  expect(home()?.counts.today).toBe(2);
  expect(single("t1")?.id).toBe("t1");
});

it("keeps the successful write's changes and neighbors when only one overlapping write fails", () => {
  for (const failing of ["older", "newer"] as const) {
    qc = new QueryClient();
    const { main } = setup();
    const older = beginTaskWrite(qc, "t1");
    setupEdit(older, { title: "First" });
    const newer = beginTaskWrite(qc, "t1");
    setupEdit(newer, { notes: "New notes" });
    const [bad, good] = failing === "older" ? [older, newer] : [newer, older];
    const saved = failing === "older" ? { notes: "New notes" } : { title: "First" };
    succeed(good, { ...main, ...saved, updatedAt: "2026-03-02T12:00:02.000Z" });
    fail(bad);

    const expectedTitle = failing === "older" ? "Main" : "First";
    expect(single("t1")).toMatchObject({
      title: expectedTitle,
      notes: failing === "older" ? "New notes" : "notes",
    });
    expect(single("n1")?.requiredBy[0]?.title).toBe(expectedTitle);
    expect(single("n2")?.dependsOn[0]?.title).toBe(expectedTitle);
    expect(single("n1")?.requiredBy[0]).toMatchObject({ id: "t1", status: "open" });
    expect(single("n2")?.dependsOn[0]).toMatchObject({ id: "t1", status: "open" });
    expect(single("n2")?.openDependencies).toBe(1);
  }
});

it("does not overwrite a newer live change when a write fails", () => {
  setup();
  const write = beginTaskWrite(qc, "t1");
  setupEdit(write, { title: "Edited" });
  noteForeignChange(qc, "t1");
  qc.setQueryData(queryKeys.task("t1"), {
    ...(single("t1") as Task),
    title: "Live",
    updatedAt: "2026-03-03T00:00:00.000Z",
  });

  fail(write);

  expect(single("t1")?.title).toBe("Live");
});

it("A: a failed edit keeps a dependency added by a newer overlapping write", () => {
  const { main } = setup();
  const n3 = task("n3", { identifier: "WEB-4", title: "Neighbor 3" });
  qc.setQueryData(queryKeys.task("n3"), n3);
  const edit = beginTaskWrite(qc, "t1");
  setupEdit(edit, { title: "Edited" });

  const dep = beginTaskWrite(qc, "t1");
  const added = ref("n3", "WEB-4", "Neighbor 3");
  const predicted = {
    ...(dep.before as Task),
    dependsOn: [...(dep.before as Task).dependsOn, added],
    openDependencies: 2,
  };
  predictTask(qc, dep, predicted);
  predictDependencyNeighbors(qc, dep, predicted);
  succeed(dep, { ...main, dependsOn: [...main.dependsOn, added], openDependencies: 2 });

  fail(edit);

  expect(single("t1")?.title).toBe("Main");
  expect(single("t1")?.dependsOn.map((dep) => dep.id)).toEqual(["n1", "n3"]);
  expect(single("t1")?.openDependencies).toBe(2);
  expect(single("n3")?.requiredBy[0]).toMatchObject({ id: "t1", title: "Main" });
  expect(home()?.reminders.at(-1)).toMatchObject({ id: "t1", title: "Main" });
  expect(
    home()
      ?.reminders.at(-1)
      ?.dependsOn.map((dep) => dep.id),
  ).toEqual(["n1", "n3"]);
  expect(home()?.needsYou.at(-1)?.task).toMatchObject({ id: "t1", title: "Main" });
});

it("B: a failed dependency write rolls back only the ref it changed", () => {
  const { main } = setup();
  const n3 = task("n3", { identifier: "WEB-4", title: "Neighbor 3" });
  const n4 = task("n4", { identifier: "WEB-5", title: "Neighbor 4" });
  qc.setQueryData(queryKeys.task("n3"), n3);
  qc.setQueryData(queryKeys.task("n4"), n4);

  const bad = beginTaskWrite(qc, "t1");
  const added3 = ref("n3", "WEB-4", "Neighbor 3");
  const with3 = {
    ...(bad.before as Task),
    dependsOn: [...(bad.before as Task).dependsOn, added3],
    openDependencies: 2,
  };
  predictTask(qc, bad, with3);
  predictDependencyNeighbors(qc, bad, with3);

  const good = beginTaskWrite(qc, "t1");
  const added4 = ref("n4", "WEB-5", "Neighbor 4");
  const with4 = {
    ...(good.before as Task),
    dependsOn: [...(good.before as Task).dependsOn, added4],
    openDependencies: 3,
  };
  predictTask(qc, good, with4);
  predictDependencyNeighbors(qc, good, with4);
  // The good write's answer doesn't include the failed write's edge, only its own.
  succeed(good, {
    ...main,
    dependsOn: [...main.dependsOn, added4],
    openDependencies: 2,
  });

  fail(bad);

  expect(single("t1")?.dependsOn.map((dep) => dep.id)).toEqual(["n1", "n4"]);
  expect(single("t1")?.requiredBy.map((dep) => dep.id)).toEqual(["n2"]);
  expect(single("t1")?.openDependencies).toBe(2);
  expect(single("n3")?.requiredBy).toEqual([]);
  expect(single("n4")?.requiredBy[0]).toMatchObject({ id: "t1", title: "Main" });
  expect(single("n1")?.requiredBy[0]).toMatchObject({ id: "t1", title: "Main" });
  expect(single("n2")?.dependsOn[0]).toMatchObject({ id: "t1", title: "Main" });
});

it("C: a failed delete restores the task everywhere with its current dependencies", () => {
  const { main, neighbor1 } = setup();
  const n3 = task("n3", { identifier: "WEB-4", title: "Neighbor 3" });
  qc.setQueryData(queryKeys.task("n3"), n3);
  const cardsKey = queryKeys.boardCards("b1", { status: "all" });
  const card = (t: Task) => {
    const { notes: _notes, ...rest } = t;
    return { ...rest, hasNotes: true };
  };
  qc.setQueryData(cardsKey, {
    boardId: "b1",
    columns: [{ stageId: "todo", tasks: [main, neighbor1].map(card), count: 2 }],
  } as unknown as BoardCards);

  const remove = beginTaskWrite(qc, "t1");
  removeTask(qc, remove.before as Task, { predicted: true });
  expect(single("t1")?.dependsOn[0]?.status).toBe("open");

  // While it is deleted, its dependency is completed and a new task depends on it.
  const done = beginTaskWrite(qc, "n1");
  predictStatus(qc, done, "done");
  succeed(done, { ...neighbor1, status: "done", completedAt: NOW, updatedAt: NOW });
  const depend = beginTaskWrite(qc, "n3");
  const predictedN3 = {
    ...n3,
    dependsOn: [ref("t1", "WEB-t1", "Main")],
    openDependencies: 1,
  };
  predictTask(qc, depend, predictedN3);
  predictDependencyNeighbors(qc, depend, predictedN3);
  succeed(depend, { ...predictedN3, updatedAt: NOW });

  fail(remove);

  expect(single("t1")).toMatchObject({ id: "t1", title: "Main" });
  expect(single("t1")?.dependsOn.map((dep) => [dep.id, dep.status])).toEqual([["n1", "done"]]);
  expect(single("t1")?.openDependencies).toBe(0);
  expect(
    single("t1")
      ?.requiredBy.map((dep) => dep.id)
      .sort(),
  ).toEqual(["n2", "n3"]);
  const restoredCard = qc
    .getQueryData<BoardCards>(cardsKey)
    ?.columns[0]?.tasks.find((task) => task.id === "t1");
  expect(restoredCard).toMatchObject({ id: "t1", title: "Main" });
  expect(restoredCard?.dependsOn.map((dep) => [dep.id, dep.status])).toEqual([["n1", "done"]]);
  expect(restoredCard?.requiredBy.map((dep) => dep.id).sort()).toEqual(["n2", "n3"]);
  expect(home()?.today.map((task) => task.id)).toEqual(["t1"]);
  expect(home()?.reminders.map((task) => task.id)).toEqual(["o-rem", "t1"]);
  expect(home()?.needsYou.map((question) => question.task.id)).toEqual(["t1"]);
  expect(home()?.counts.today).toBe(1);
  expect(
    home()
      ?.reminders.at(-1)
      ?.dependsOn.map((dep) => [dep.id, dep.status]),
  ).toEqual([["n1", "done"]]);
  expect(
    home()
      ?.reminders.at(-1)
      ?.requiredBy.map((dep) => dep.id)
      .sort(),
  ).toEqual(["n2", "n3"]);
});
