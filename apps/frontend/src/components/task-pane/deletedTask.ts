/** What bringing back a deleted task came to. `parent` has to be restored before the task itself can. */
export type RestoreRefusal = { reason: string; final?: boolean; parent?: string };

const REMOVED = "It is no longer in Trash, so it can't be restored.";
const BOARD_DELETED = "Its board was deleted. Restore the board from Trash to bring the task back.";

/** Words for a refused restore, and what is still possible. `parents` are its parent tasks, outermost first. */
export function restoreRefusal(
  { status, message }: { status: number; message: string },
  { boardDeleted, parents }: { boardDeleted: boolean; parents: readonly string[] },
): RestoreRefusal {
  if (boardDeleted) return { reason: BOARD_DELETED, final: true };
  if (status === 404) return { reason: REMOVED, final: true };
  const named = /restore (\S+) instead/.exec(message)?.[1];
  const parent = /restore the task first/.test(message) ? parents.at(-1) : parents.find((id) => id === named);
  if (parent) return { reason: `It belongs to ${parent}, which was deleted too.`, parent };
  const text = message.replace(/^restore: /, "").trim();
  return { reason: `${text.charAt(0).toUpperCase()}${text.slice(1)}` };
}

export const deletedBoardRefusal: RestoreRefusal = { reason: BOARD_DELETED, final: true };
