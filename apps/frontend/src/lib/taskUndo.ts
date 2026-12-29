import type { Task, TaskPatch } from "@taskboard/client";

type Fields = Partial<Omit<Task, "notes">>;
const FIELDS = ["priority", "dueAt", "remindOffset", "recurrence", "assigneeId"] as const;

const isEmpty = (value: unknown) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** Whether two values of a field are the same. Several options are the same in any order. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item) => b.includes(item));
  return a === b;
}

/**
 * The patch that takes `patch` back: `before` is the task as it was, `saved` what the server made of it.
 * Null when `current` shows that one of the fields was changed again since.
 */
export function undoPatch(
  patch: TaskPatch,
  before: Fields,
  saved: Fields,
  current: Fields,
): TaskPatch | null {
  const undo: TaskPatch = {};
  const isUntouched = (field: (typeof FIELDS)[number]) => sameValue(current[field], saved[field]);
  for (const field of FIELDS) {
    if (patch[field] === undefined) continue;
    if (!isUntouched(field)) return null;
    Object.assign(undo, { [field]: before[field] ?? null });
  }
  // Tells the server which change this takes back, so it may put back a person turned off since.
  if (patch.assigneeId !== undefined) undo.undo = { assigneeId: saved.assigneeId ?? null };
  for (const id of Object.keys(patch.properties ?? {})) {
    if (!sameValue(current.properties?.[id], saved.properties?.[id])) return null;
    undo.properties = { ...undo.properties, [id]: before.properties?.[id] ?? null };
  }
  if (patch.dueAt !== undefined) {
    // Both hang on the date. Without one they go, so taking a new date back must not take newer ones along.
    if (!before.dueAt && !(isUntouched("remindOffset") && isUntouched("recurrence"))) return null;
    if (patch.dueAt === null) {
      undo.remindOffset = before.remindOffset ?? null;
      undo.recurrence = before.recurrence ?? null;
    }
  } else if (!current.dueAt && (!isEmpty(undo.remindOffset) || !isEmpty(undo.recurrence))) {
    return null;
  }
  return undo;
}

/** The list without the item that was added, or with the one that was removed; null when that already changed. */
export function undoItem<T extends { id: string }>(
  current: readonly T[],
  item: T,
  added: boolean,
): T[] | null {
  if (current.some(({ id }) => id === item.id) !== added) return null;
  return added ? current.filter(({ id }) => id !== item.id) : [...current, item];
}

/** What goes when a task's date is cleared: "date", "date and repeat", "date, repeat and reminder". */
export function clearedWithDate({ recurrence, remindOffset }: Fields): string {
  const others = [...(recurrence ? ["repeat"] : []), ...(isEmpty(remindOffset) ? [] : ["reminder"])];
  const last = others.pop();
  return last ? `${["date", ...others].join(", ")} and ${last}` : "date";
}
