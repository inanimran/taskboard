import type { Board } from "@taskboard/client";

type ListState = "loading" | "failed" | "loaded";
export const listState = ({ data, isError }: { data: unknown; isError: boolean }): ListState =>
  data ? "loaded" : isError ? "failed" : "loading";

export const archivedReason = (name: string) => `${name} is archived. Unarchive it to add tasks.`;

/** Why a typed task has no board to go to. `locked` is the only board the field adds to, as far as it is known. */
export function quickAddProblem({
  list,
  locked,
}: {
  /** The list of active boards. */
  list: ListState;
  locked?: { board: Pick<Board, "name" | "archivedAt"> | undefined; deleted: boolean };
}): string {
  if (locked?.deleted) return "This board was deleted. Restore it from Trash to add tasks.";
  if (locked?.board?.archivedAt) return archivedReason(locked.board.name);
  if (list === "failed") return "Could not load the boards. Check your connection and try again.";
  if (list === "loading" || locked) return "The boards are still loading. Try again in a moment.";
  return "There is no board to add tasks to. Create a board first.";
}
