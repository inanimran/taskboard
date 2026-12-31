import { QueryClientProvider } from "@tanstack/react-query";
import type { Task, TaskPatch } from "@taskboard/client";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { queryKeys } from "../api/keys";
import { openWorkspaceFor } from "../testing";
import { ToastProvider, useToast } from "../ui";
import { type TaskActions, useTaskActions } from "./useTaskActions";

afterEach(() => vi.restoreAllMocks());

let actions: TaskActions;
let undoNewest: () => void;
function Page() {
  actions = useTaskActions();
  undoNewest = useToast().undoNewest;
  return null;
}

function renderActions(qc: ReturnType<typeof openWorkspaceFor>["qc"]) {
  renderToString(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(ToastProvider, null, createElement(Page)),
    ),
  );
}

const taskOf = (labels: Task["labels"] = [], fields: Partial<Task> = {}): Task =>
  ({
    id: "t1",
    identifier: "WEB-1",
    title: "Task",
    notes: null,
    boardId: "b1",
    status: "open",
    labels,
    dependsOn: [],
    requiredBy: [],
    openDependencies: 0,
    progress: { done: 0, total: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...fields,
  }) as unknown as Task;

it("sends only the label difference, and undo leaves a label added meanwhile alone", async () => {
  const bug = { id: "bug", name: "Bug", color: null };
  const later = { id: "later", name: "Later", color: null };
  let stored = taskOf();
  const sent: TaskPatch[] = [];
  const { api, qc } = openWorkspaceFor("dora");
  const apply = (task: Task, patch: TaskPatch): Task => {
    const labels = [...task.labels];
    for (const id of patch.addLabelIds ?? [])
      if (!labels.some((label) => label.id === id)) labels.push(id === bug.id ? bug : later);
    let next = labels.filter((label) => !patch.removeLabelIds?.includes(label.id));
    next = next.map((label) => (label.id === bug.id ? bug : later));
    return { ...task, labels: next, updatedAt: new Date(Date.now() + 1).toISOString() };
  };
  vi.spyOn(api.tasks, "get").mockImplementation(async () => stored);
  vi.spyOn(api.tasks, "update").mockImplementation(async (_id, patch) => {
    sent.push(patch);
    stored = apply(stored, patch);
    return stored;
  });
  qc.setQueryData(queryKeys.task("t1"), stored);
  renderActions(qc);

  actions.setLabel(stored, bug, true);
  await vi.waitFor(() => expect(stored.labels).toEqual([bug]));
  expect(sent).toEqual([{ addLabelIds: ["bug"] }]);

  stored = { ...stored, labels: [bug, later] };
  qc.setQueryData(queryKeys.task("t1"), stored);
  undoNewest();
  await vi.waitFor(() => expect(stored.labels).toEqual([later]));
  expect(sent).toEqual([{ addLabelIds: ["bug"] }, { removeLabelIds: ["bug"] }]);
});

it("keeps quick label clicks when their answers arrive out of order", async () => {
  const first = { id: "first", name: "First", color: null };
  const second = { id: "second", name: "Second", color: null };
  const sent: TaskPatch[] = [];
  let resolveFirst: (task: Task) => void = () => {};
  let resolveSecond: (task: Task) => void = () => {};
  const answerFirst = taskOf([first], { updatedAt: "2026-01-01T00:00:01.000Z" });
  const answerBoth = taskOf([first, second], { updatedAt: "2026-01-01T00:00:02.000Z" });
  const storedTask = taskOf();
  const { api, qc } = openWorkspaceFor("dora");
  vi.spyOn(api.tasks, "get").mockImplementation(async () => storedTask);
  vi.spyOn(api.tasks, "update").mockImplementation((_id, patch) => {
    sent.push(patch);
    return new Promise<Task>((resolve) => {
      if (patch.addLabelIds?.includes(first.id)) resolveFirst = resolve;
      else resolveSecond = resolve;
    });
  });
  qc.setQueryData(queryKeys.task("t1"), storedTask);
  renderActions(qc);

  actions.setLabel(storedTask, first, true);
  await vi.waitFor(() =>
    expect(qc.getQueryData<Task>(queryKeys.task("t1"))?.labels.map(({ id }) => id)).toEqual(["first"]),
  );
  actions.setLabel(storedTask, second, true);
  await vi.waitFor(() =>
    expect(
      qc
        .getQueryData<Task>(queryKeys.task("t1"))
        ?.labels.map(({ id }) => id)
        .sort(),
    ).toEqual(["first", "second"]),
  );
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  expect(sent).toEqual([{ addLabelIds: ["first"] }, { addLabelIds: ["second"] }]);

  resolveSecond(answerBoth);
  await Promise.resolve();
  resolveFirst(answerFirst);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(
    qc
      .getQueryData<Task>(queryKeys.task("t1"))
      ?.labels.map(({ id }) => id)
      .sort(),
  ).toEqual(["first", "second"]);
});

it("puts a failed label change back", async () => {
  const bug = { id: "bug", name: "Bug", color: null };
  const stored = taskOf([bug]);
  let rejectUpdate: (error: Error) => void = () => {};
  const { api, qc } = openWorkspaceFor("dora");
  vi.spyOn(api.tasks, "get").mockImplementation(async () => stored);
  vi.spyOn(api.tasks, "update").mockImplementation(
    () => new Promise<Task>((_resolve, reject) => (rejectUpdate = reject)),
  );
  qc.setQueryData(queryKeys.task("t1"), stored);
  renderActions(qc);

  actions.setLabel(stored, bug, false);
  await vi.waitFor(() => expect(qc.getQueryData<Task>(queryKeys.task("t1"))?.labels).toEqual([]));
  rejectUpdate(new Error("Nope"));
  await vi.waitFor(() => expect(qc.getQueryData<Task>(queryKeys.task("t1"))?.labels).toEqual([bug]));
});

it("undoes several assignee changes in a row, each naming the person it takes the task from", async () => {
  const people = ["alice", "bob", "carol"].map((id) => ({ id, username: id, disabled: false }));
  let stored = {
    id: "t1",
    identifier: "WEB-1",
    title: "Task",
    notes: null,
    boardId: "b1",
    assigneeId: null,
    assignee: null,
    dependsOn: [],
    requiredBy: [],
    labels: [],
    progress: { done: 0, total: 0 },
  } as unknown as Task;
  const sent: TaskPatch[] = [];
  const { api, qc } = openWorkspaceFor("dora");
  vi.spyOn(api.tasks, "get").mockImplementation(async () => stored);
  vi.spyOn(api.tasks, "update").mockImplementation(async (_id, patch) => {
    // The server's rule: whoever the undone change set must still have the task.
    if (patch.undo && patch.undo.assigneeId !== stored.assigneeId) throw new Error("changed again");
    sent.push(patch);
    const assignee = people.find(({ id }) => id === patch.assigneeId) ?? null;
    stored = { ...stored, assigneeId: patch.assigneeId ?? null, assignee };
    return stored;
  });
  qc.setQueryData(queryKeys.users, people);
  qc.setQueryData(queryKeys.task("t1"), stored);
  renderToString(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(ToastProvider, null, createElement(Page)),
    ),
  );

  for (const id of ["alice", "bob", "carol"]) {
    actions.setAssignee(stored, id);
    await vi.waitFor(() => expect(stored.assigneeId).toBe(id));
  }
  for (const back of ["bob", "alice", null]) {
    undoNewest();
    await vi.waitFor(() => expect(stored.assigneeId).toBe(back));
  }
  expect(sent.slice(3)).toEqual([
    { assigneeId: "bob", undo: { assigneeId: "carol" } },
    { assigneeId: "alice", undo: { assigneeId: "bob" } },
    { assigneeId: null, undo: { assigneeId: "alice" } },
  ]);
});
