import type { UniqueIdentifier } from "@dnd-kit/core";

/** Sortable ids: columns are `stage:<key>`, cards are `task:<taskId>`. */
export const COLUMN_PREFIX = "stage:";
export const CARD_PREFIX = "task:";
/** Column key of legacy tasks without a stage. */
export const UNSTAGED_KEY = "__none__";

/** Visible task ids per column key, in display order. */
export type Lists = Record<string, string[]>;

export const columnKeyOf = (stageId: string | null) => stageId ?? UNSTAGED_KEY;
export const isColumnId = (id: UniqueIdentifier) => String(id).startsWith(COLUMN_PREFIX);
export const columnKeyFromId = (id: UniqueIdentifier) => String(id).slice(COLUMN_PREFIX.length);
export const taskIdFromId = (id: UniqueIdentifier) => String(id).slice(CARD_PREFIX.length);

/** The column key a sortable id belongs to: the column itself, or the column holding the card. */
export function findContainer(id: UniqueIdentifier, lists: Lists): string | null {
  if (isColumnId(id)) return columnKeyFromId(id);
  const taskId = taskIdFromId(id);
  return Object.keys(lists).find((key) => lists[key]?.includes(taskId)) ?? null;
}

/** The column at `x`, or the closest one when `x` is in a gap or beyond the last column. */
export function nearestColumn(
  x: number,
  columns: Iterable<readonly [UniqueIdentifier, { left: number; right: number }]>,
): UniqueIdentifier | null {
  let nearest: UniqueIdentifier | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const [id, { left, right }] of columns) {
    const distance = Math.max(left - x, x - right, 0);
    if (distance < nearestDistance) {
      nearest = id;
      nearestDistance = distance;
    }
  }
  return nearest;
}
