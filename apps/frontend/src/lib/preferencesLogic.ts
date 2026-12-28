import { isValidTimezone } from "@taskboard/core/browser";

/** The browser's own time zone when it is usable and differs from the saved one. */
export function browserTimezoneOffer(saved: string, browser: string | undefined): string | null {
  const candidate = browser?.trim();
  if (!candidate || !isValidTimezone(candidate)) return null;
  return candidate === saved ? null : candidate;
}

export function boardOptionsForDefault(
  boards: ReadonlyArray<{ id: string; name: string; key: string }>,
): Array<{ value: string; label: string }> {
  return boards.map((board) => ({ value: board.id, label: `${board.name} (${board.key})` }));
}

export function activeDefaultBoard(
  defaultBoardId: string | null | undefined,
  boards: ReadonlyArray<{ id: string }>,
): string {
  if (defaultBoardId && boards.some((board) => board.id === defaultBoardId)) return defaultBoardId;
  return boards[0]?.id ?? "";
}
