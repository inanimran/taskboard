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
