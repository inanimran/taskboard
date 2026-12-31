/** Pure ranking and match highlighting for the command palette. */

export function labelMatchesQuery(label: string, query: string): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return false;
  const lower = label.toLowerCase();
  const words = lower.split(/[\s\-_/.,:;()[\]{}]+/).filter(Boolean);
  return terms.every(
    (term) => lower.includes(term) && (words.some((w) => w.startsWith(term)) || lower.includes(term)),
  );
}

const THEME_TOGGLE_WORDS = ["dark", "light", "appearance", "mode"] as const;
const THEME_LABEL_WORDS = ["toggle", "theme"] as const;

/** Toggle theme also matches when every word starts a theme word or a label word, with a 3-letter theme word. */
export function themeToggleMatchesQuery(query: string): boolean {
  if (labelMatchesQuery("Toggle theme", query)) return true;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  let longThemeWord = false;
  for (const word of words) {
    const theme = THEME_TOGGLE_WORDS.some((candidate) => candidate.startsWith(word));
    const label = THEME_LABEL_WORDS.some((candidate) => candidate.startsWith(word));
    if (!theme && !label) return false;
    if (theme && word.length >= 3) longThemeWord = true;
  }
  return longThemeWord;
}

export type PaletteRankable = {
  identifier: string;
  title: string | null;
  status: "open" | "done";
  updatedAt: string;
  labels?: Array<{ name: string }>;
};

export type PaletteBoardRankable = {
  name: string;
  key: string;
};

const WORD_START = /[\s\-_/.,:;()[\]{}]/;

function isWordStart(text: string, index: number): boolean {
  return index === 0 || WORD_START.test(text[index - 1] ?? "");
}

function indexOfWhole(text: string, q: string): { index: number; wordStart: boolean } | null {
  if (!q) return null;
  const lower = text.toLowerCase();
  const index = lower.indexOf(q);
  if (index < 0) return null;
  return { index, wordStart: isWordStart(lower, index) };
}

function fieldsOf(task: PaletteRankable): string[] {
  return [task.identifier, task.title ?? "", ...(task.labels ?? []).map((label) => label.name)];
}

/**
 * Rank one task against a query:
 * 0 exact id, 1 title starts with the query, 2 a word starts with the query, 3 inside a word.
 * Returns null when not every term matches.
 */
export function rankTask(task: PaletteRankable, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const id = task.identifier.toLowerCase();
  const title = (task.title ?? "").toLowerCase();

  if (id === q) return 0;
  if (title.startsWith(q)) return 1;

  const whole = fieldsOf(task)
    .map((field) => indexOfWhole(field, q))
    .find((hit): hit is { index: number; wordStart: boolean } => hit !== null);
  if (whole) return whole.wordStart ? 2 : 3;

  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length > 1) {
    let allWordStart = true;
    for (const term of terms) {
      const hit = fieldsOf(task)
        .map((field) => indexOfWhole(field, term))
        .find((candidate): candidate is { index: number; wordStart: boolean } => candidate !== null);
      if (!hit) return null;
      if (!hit.wordStart) allWordStart = false;
    }
    return allWordStart ? 2 : 3;
  }
  return null;
}

/** Tasks in rank order; ties prefer open over done, then the most recently changed. */
export function rankTasks<T extends PaletteRankable>(tasks: T[], query: string, limit = 15): T[] {
  if (!query.trim()) return [];
  const scored: Array<{ task: T; rank: number }> = [];
  for (const task of tasks) {
    const rank = rankTask(task, query);
    if (rank !== null) scored.push({ task, rank });
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(a.task.status === "done") - Number(b.task.status === "done") ||
      (b.task.updatedAt ?? "").localeCompare(a.task.updatedAt ?? ""),
  );
  return scored.slice(0, limit).map((entry) => entry.task);
}

/** Boards match on word starts only (name or key), and every query term must match. */
export function boardMatchesQuery(board: PaletteBoardRankable, query: string): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return false;
  const words = `${board.name} ${board.key}`
    .toLowerCase()
    .split(/[\s\-_/.,:;()[\]{}]+/)
    .filter(Boolean);
  return terms.every((term) => words.some((word) => word.startsWith(term)));
}

export function rankBoards<T extends PaletteBoardRankable>(boards: T[], query: string): T[] {
  return boards.filter((board) => boardMatchesQuery(board, query));
}

/** Boards that belong above tasks: key equal, name start, then a word of the name starts with the query. */
export function boardTopRank(board: PaletteBoardRankable, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  if (board.key.trim().toLowerCase() === q) return 0;
  const name = board.name.trim().toLowerCase();
  if (name.startsWith(q)) return 1;
  const words = name.split(/[\s\-_/.,:;()[\]{}]+/).filter(Boolean);
  return words.some((word) => word.startsWith(q)) ? 2 : null;
}

export function topBoards<T extends PaletteBoardRankable>(boards: T[], query: string, limit = 2): T[] {
  return boards
    .map((board, index) => ({ board, index, rank: boardTopRank(board, query) }))
    .filter((entry): entry is { board: T; index: number; rank: number } => entry.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.board);
}

export type MatchRange = { start: number; end: number };

/** Character ranges to emphasise for a query (whole query or every term), merged and sorted. */
export function matchRanges(text: string, query: string): MatchRange[] {
  const lowerText = text.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = [q, ...q.split(/\s+/).filter(Boolean)];
  const found: MatchRange[] = [];
  for (const term of new Set(terms)) {
    if (!term) continue;
    let from = 0;
    while (from <= lowerText.length - term.length) {
      const index = lowerText.indexOf(term, from);
      if (index < 0) break;
      found.push({ start: index, end: index + term.length });
      from = index + term.length;
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: MatchRange[] = [];
  for (const range of found) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}
