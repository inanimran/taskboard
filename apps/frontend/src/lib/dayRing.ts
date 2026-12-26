export type DayRingState = {
  done: number;
  /** Done today plus still due today. Overdue tasks don't count, so the ring never scolds. */
  total: number;
  /** 0 to 1. */
  fraction: number;
  /** Nothing was due and nothing is done: a full ring that says nothing. */
  quiet: boolean;
};

export function ringOf(doneToday: number, dueToday: number): DayRingState {
  const done = Math.max(0, doneToday);
  const total = done + Math.max(0, dueToday);
  return { done, total, fraction: total === 0 ? 1 : done / total, quiet: total === 0 };
}

export function ringText({ done, total }: DayRingState): string | null {
  if (total === 0) return null;
  if (done === 0) return `${total} due today`;
  return `${done} of ${total} done today`;
}
