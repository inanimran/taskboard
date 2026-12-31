import type { NewTask, Task, TaskPatch, WorkspaceClient } from "@taskboard/client";
import { isApiError } from "../../api/client";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";
import { type IdempotentResult, sendIdempotent } from "../../api/idempotency";

type Input = NewTask & { boardId: string };

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/**
 * What turns a task made from `before` into the one that `after` asks for, or null when they are the same.
 * It goes through only while each of those fields still is what the first request made it.
 */
export function changeBetween(before: Input, after: Input): TaskPatch | null {
  const patch: TaskPatch = {};
  const expected: NonNullable<TaskPatch["expected"]> = {};
  if (before.title !== after.title) {
    patch.title = after.title ?? null;
    expected.title = before.title ?? null;
  }
  if (before.dueAt !== after.dueAt) {
    patch.dueAt = after.dueAt ?? null;
    expected.dueAt = before.dueAt ?? null;
  }
  if (before.priority !== after.priority) {
    patch.priority = after.priority ?? "none";
    expected.priority = before.priority ?? "none";
  }
  if (before.recurrence !== after.recurrence) {
    patch.recurrence = after.recurrence ?? null;
    expected.recurrence = before.recurrence ?? null;
  }
  // Without a date a reminder and a repeat go as well, also ones that somebody else has set.
  if (patch.dueAt === null) {
    expected.remindOffset = before.remindOffset ?? null;
    expected.recurrence = before.recurrence ?? null;
  }
  if (before.assigneeId !== after.assigneeId) {
    patch.assigneeId = after.assigneeId ?? null;
    expected.assigneeId = before.assigneeId ?? null;
  }
  const moves = before.boardId !== after.boardId;
  if (moves) {
    patch.boardId = after.boardId;
    expected.boardId = before.boardId;
  }
  if (after.stageId && (moves || before.stageId !== after.stageId)) patch.stageId = after.stageId;
  if (before.stageId && (moves || patch.stageId)) expected.stageId = before.stageId;
  const [had, wants] = [before.labelIds ?? [], after.labelIds ?? []];
  // Labels belong to a board, so none come along to another one.
  if (moves) {
    patch.labelIds = wants;
    expected.labelIds = had;
  } else if (!same(had, wants)) {
    const added = wants.filter((id) => !had.includes(id));
    const removed = had.filter((id) => !wants.includes(id));
    if (added.length) patch.addLabelIds = added;
    if (removed.length) patch.removeLabelIds = removed;
    expected.labelIds = had;
  }
  return Object.keys(patch).length > 0 ? { ...patch, expected } : null;
}

/** Takes such a change back, as long as nobody has changed one of its fields since. */
export function changeBack({ expected: _, ...patch }: TaskPatch, before: Task, after: Task): TaskPatch {
  const labelKeys = new Set(["labelIds", "addLabelIds", "removeLabelIds"]);
  const fieldsOf = (task: Task) => ({ ...task, labelIds: task.labels.map(({ id }) => id) });
  const [old, now] = [fieldsOf(before), fieldsOf(after)];
  const fields = Object.keys(patch).filter((key) => !labelKeys.has(key)) as (keyof typeof old)[];
  // Whichever way it goes, one side without a date has neither of these.
  if (patch.dueAt !== undefined && !(before.dueAt && after.dueAt)) fields.push("remindOffset", "recurrence");
  if (patch.boardId !== undefined) fields.push("stageId");
  const pick = (task: typeof old) => Object.fromEntries(fields.map((field) => [field, task[field]]));
  const back: TaskPatch = {
    ...pick(old),
    expected: pick(now),
    // Tells the server which change this takes back, so it may put back a person turned off since.
    ...(patch.assigneeId !== undefined ? { undo: { assigneeId: after.assigneeId } } : {}),
  };
  const [had, has] = [old.labelIds, now.labelIds];
  if (patch.labelIds !== undefined) {
    back.labelIds = had;
    back.expected = { ...back.expected, labelIds: has };
  } else if (patch.addLabelIds !== undefined || patch.removeLabelIds !== undefined) {
    const added = has.filter((id) => !had.includes(id));
    const removed = had.filter((id) => !has.includes(id));
    if (added.length) back.removeLabelIds = added;
    if (removed.length) back.addLabelIds = removed;
    back.expected = { ...back.expected, labelIds: has };
  }
  return back;
}

/** An edit that became a change of the task an earlier request had made. */
export type AddedChange = { patch: TaskPatch; before: Task; after: Task };

/**
 * Sends a quick add under its key. One that was edited after a failure keeps its key: nobody knows whether
 * the first request arrived. If it did, the server says that the key belongs to another request; asking
 * for that one again gives the task it made, which then gets the edited fields. So there is one task
 * either way, also when an earlier request arrives late. When somebody has changed those fields since,
 * the task stays as it is and this fails with `stale_write`.
 */
export async function sendAdd({
  vars,
  earlier,
  create,
  tasks,
  onChangeKey,
  onChanged,
}: {
  vars: QuickCreateVars & { idempotencyKey: string };
  /** What was sent under the same key before, the latest last. */
  earlier: readonly QuickCreateVars[];
  create: (vars: QuickCreateVars) => Promise<Task>;
  tasks: Pick<WorkspaceClient["tasks"], "create" | "update">;
  onChangeKey: (key: string) => void;
  onChanged?: (change: AddedChange) => void;
}): Promise<IdempotentResult<Task>> {
  const isConflict = (error: unknown) =>
    isApiError(error) && error.status === 409 && error.code === "idempotency_conflict";
  let first = true;
  return await sendIdempotent(vars.idempotencyKey, onChangeKey, async (idempotencyKey) => {
    const isFirst = first;
    first = false;
    try {
      return await create({ ...vars, idempotencyKey });
    } catch (error) {
      if (!isFirst || !isConflict(error)) throw error;
      for (const { input } of [...earlier].reverse()) {
        let before: Task;
        try {
          before = await tasks.create(input, { idempotencyKey });
        } catch (reason) {
          if (isConflict(reason)) continue;
          throw reason;
        }
        const patch = changeBetween(input, vars.input);
        if (!patch) return before;
        const after = await tasks.update(before.id, patch);
        onChanged?.({ patch, before, after });
        return after;
      }
      throw error;
    }
  });
}
