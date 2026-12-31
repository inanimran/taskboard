import {
  type NewTask,
  StaleWriteError,
  type Task,
  TaskboardApiError,
  type TaskPatch,
} from "@taskboard/client";
import { expect, it } from "vitest";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";
import { type AddedChange, changeBack, changeBetween, sendAdd } from "./sendAdd";

type Input = NewTask & { boardId: string };
const varsOf = (input: Partial<Input>, idempotencyKey = "k1") =>
  ({
    input: { boardId: "b1", ...input },
    labels: [],
    tz: "UTC",
    idempotencyKey,
  }) as unknown as QuickCreateVars & {
    idempotencyKey: string;
  };

const unset: Record<string, unknown> = { priority: "none", labelIds: [] };

/** Keeps keys like the server: a key belongs to its first request, and gives that one's answer again. */
function fakeServer() {
  const tasks: (Record<string, unknown> & { id: string })[] = [];
  const keys = new Map<string, { hash: string; id: string }>();
  const log: string[] = [];
  const create = async (input: Input, { idempotencyKey: key = "" } = {}) => {
    const known = keys.get(key);
    if (known && known.hash !== JSON.stringify(input)) {
      throw new TaskboardApiError(409, "idempotency_conflict", "used for another request");
    }
    if (!known) {
      const task = { id: `t${tasks.length + 1}`, ...input };
      tasks.push(task);
      keys.set(key, { hash: JSON.stringify(input), id: task.id });
      return task as unknown as Task;
    }
    const found = tasks.find(({ id }) => id === known.id);
    if (!found) throw new TaskboardApiError(409, "idempotency_gone", "deleted since");
    return found as unknown as Task;
  };
  const change = (id: string, patch: TaskPatch) => {
    const task = (tasks.find((item) => item.id === id) ?? {}) as Record<string, unknown>;
    log.push(JSON.stringify(patch));
    const { addLabelIds, removeLabelIds, ...rest } = patch;
    Object.assign(task, rest);
    if (addLabelIds || removeLabelIds) {
      const current = ((task.labelIds as string[] | undefined) ?? []).slice();
      const next = new Set(current);
      for (const labelId of addLabelIds ?? []) next.add(labelId);
      for (const labelId of removeLabelIds ?? []) next.delete(labelId);
      task.labelIds = [...next];
    }
    return task as unknown as Task;
  };
  const sorted = (ids: readonly string[] | null | undefined) => [...new Set(ids ?? [])].sort().join();
  const api = {
    create: create as never,
    update: async (id: string, { expected = {}, ...patch }: TaskPatch) => {
      const task = tasks.find((item) => item.id === id) ?? {};
      const stale = Object.entries(expected).some(([field, value]) => {
        if (field === "labelIds") {
          const stored = sorted((task as Record<string, unknown>).labelIds as string[] | undefined);
          const started = sorted(value as string[] | null | undefined);
          let wants: string | undefined;
          if (patch.labelIds !== undefined) {
            wants = sorted(patch.labelIds);
          } else if (patch.addLabelIds !== undefined || patch.removeLabelIds !== undefined) {
            const next = new Set((value as string[] | null | undefined) ?? []);
            for (const labelId of patch.addLabelIds ?? []) next.add(labelId);
            for (const labelId of patch.removeLabelIds ?? []) next.delete(labelId);
            wants = sorted([...next]);
          }
          return stored !== started && stored !== wants;
        }
        const stored = (task as Record<string, unknown>)[field] ?? unset[field] ?? null;
        const next = (patch as Record<string, unknown>)[field];
        return (
          JSON.stringify(stored) !== JSON.stringify(value) &&
          (next === undefined || JSON.stringify(stored) !== JSON.stringify(next))
        );
      });
      if (stale) throw new StaleWriteError(409, "The task was changed since", {}, task as Task);
      return change(id, patch);
    },
  };
  const changes: AddedChange[] = [];
  const send = (vars: ReturnType<typeof varsOf>, earlier: QuickCreateVars[] = []) =>
    sendAdd({
      onChanged: (made) => changes.push(made),
      vars,
      earlier,
      create: ({ input, idempotencyKey }) => create(input, { idempotencyKey }),
      tasks: api,
      onChangeKey: (key) => log.push(`new key ${key.length > 0}`),
    });
  return { tasks, log, create, send, changes };
}

const first = varsOf({ title: "Alpha task", priority: "high" });
const edited = varsOf({ title: "Alpha task edited Beta", labelIds: ["l1"] });

it("changes the task of the first request when that one did arrive", async () => {
  const { tasks, send, create, log } = fakeServer();
  await create(first.input, { idempotencyKey: "k1" });
  expect(await send(edited, [first])).toMatchObject({ ok: true, value: { id: "t1" } });
  expect(tasks).toEqual([
    { id: "t1", boardId: "b1", title: "Alpha task edited Beta", priority: "none", labelIds: ["l1"] },
  ]);
  // In one request, so nobody gets in between.
  expect(log).toHaveLength(1);
});

it("changes nothing when somebody has changed one of those fields since", async () => {
  for (const theirs of [{ title: "Renamed by an agent" }, { priority: "low" }, { labelIds: ["l2"] }]) {
    const { tasks, send, create, changes } = fakeServer();
    await create(first.input, { idempotencyKey: "k1" });
    Object.assign(tasks[0] ?? {}, theirs);
    const before = structuredClone(tasks);
    const result = await send(edited, [first]);
    expect(result).toMatchObject({
      ok: false,
      gone: false,
      error: { code: "stale_write", task: { id: "t1" } },
    });
    expect(tasks).toEqual(before);
    expect(changes).toEqual([]);
  }
});

it("retries a quick add whose changed label was saved before its answer was lost", async () => {
  const { tasks, send, create } = fakeServer();
  await create(first.input, { idempotencyKey: "k1" });
  expect(await send(edited, [first])).toMatchObject({ ok: true, value: { id: "t1", labelIds: ["l1"] } });
  const saved = structuredClone(tasks);
  expect(await send(edited, [first])).toMatchObject({ ok: true, value: { id: "t1", labelIds: ["l1"] } });
  expect(tasks).toEqual(saved);
});

it("says what it changed, only when it changed a task that was there", async () => {
  const there = fakeServer();
  await there.create(first.input, { idempotencyKey: "k1" });
  await there.send(edited, [first]);
  expect(there.changes).toMatchObject([{ patch: { title: "Alpha task edited Beta" }, after: { id: "t1" } }]);
  const fresh = fakeServer();
  await fresh.send(edited, [first]);
  expect(fresh.changes).toEqual([]);
});

it("makes one task when it did not, also if the first request arrives late", async () => {
  const { tasks, send, create } = fakeServer();
  expect(await send(edited, [first])).toMatchObject({ ok: true });
  await expect(create(first.input, { idempotencyKey: "k1" })).rejects.toMatchObject({ status: 409 });
  expect(tasks.map(({ title }) => title)).toEqual(["Alpha task edited Beta"]);
});

it("finds whichever of several edits arrived", async () => {
  for (const arrived of [first, edited]) {
    const { tasks, send, create } = fakeServer();
    await create(arrived.input, { idempotencyKey: "k1" });
    await send(varsOf({ title: "Third try" }), [first, edited]);
    expect(tasks.map(({ title }) => title)).toEqual(["Third try"]);
  }
});

it("adds it anew when the key belongs to nothing it knows, and says when the task was deleted since", async () => {
  const unknown = fakeServer();
  await unknown.create(varsOf({ title: "Something else" }).input, { idempotencyKey: "k1" });
  expect(await unknown.send(edited)).toMatchObject({ ok: true });
  expect(unknown.tasks).toHaveLength(2);

  const deleted = fakeServer();
  await deleted.create(first.input, { idempotencyKey: "k1" });
  deleted.tasks.pop();
  expect(await deleted.send(edited, [first])).toMatchObject({ ok: false, gone: true });
  expect(deleted.tasks).toEqual([]);
});

it("changes only what the edit changed, and expects what the first request had there", () => {
  const before = { title: "A", boardId: "b1", dueAt: "2026-12-30", labelIds: ["l1", "l2"] } as Input;
  expect(changeBetween(before, { ...before, position: 5, labelIds: ["l2", "l1"] })).toBeNull();
  expect(changeBetween(before, { ...before, title: "B" })).toEqual({ title: "B", expected: { title: "A" } });
  expect(changeBetween(before, { title: "A", boardId: "b2", stageId: "s9", assigneeId: "sam" })).toEqual({
    boardId: "b2",
    stageId: "s9",
    dueAt: null,
    assigneeId: "sam",
    labelIds: [],
    // Clearing the date takes a reminder and a repeat along.
    expected: {
      boardId: "b1",
      dueAt: "2026-12-30",
      remindOffset: null,
      recurrence: null,
      assigneeId: null,
      labelIds: ["l1", "l2"],
    },
  });
});

it("takes such a change back, unless one of the fields was changed again", () => {
  const task = (fields: object) =>
    ({
      title: "A",
      dueAt: null,
      remindOffset: null,
      recurrence: null,
      labels: [],
      ...fields,
    }) as unknown as Task;
  const patch = { title: "B", dueAt: "2026-12-30", assigneeId: "sam", expected: { title: "A" } };
  const after = task({ title: "B", dueAt: "2026-12-30", assigneeId: "sam", notes: "Theirs" });
  expect(changeBack(patch, task({ assigneeId: null }), after)).toEqual({
    title: "A",
    dueAt: null,
    remindOffset: null,
    recurrence: null,
    assigneeId: null,
    undo: { assigneeId: "sam" },
    expected: { title: "B", dueAt: "2026-12-30", remindOffset: null, recurrence: null, assigneeId: "sam" },
  });
});
