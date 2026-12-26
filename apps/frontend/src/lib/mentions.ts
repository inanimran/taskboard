import type { TaskMentionRef } from "@taskboard/client";
import type { MentionMatch } from "@taskboard/core/browser";
import { rankTask } from "../components/paletteRanking";

export const MENTION_TITLE_MAX = 60;
const MAX_TRIGGER_QUERY = 60;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export function shortenMentionTitle(title: string | null | undefined, max = MENTION_TITLE_MAX): string {
  const clean = (title ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  // At the end of a word, unless that would drop most of a very long one.
  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

export type MentionLookupSources = {
  mentions?: readonly TaskMentionRef[];
  picked?: ReadonlyMap<string, TaskMentionRef>;
  lookupTask?: (identifier: string) => TaskMentionRef | undefined;
  sourceTaskId?: string;
};

/**
 * Resolves a parsed `@KEY-N` token to its target task metadata. Server-supplied `mentions` take
 * precedence (matching the written id first, so moved tasks stay linked), then freshly picked
 * mentions and cached tasks. Self-mentions and unknown ids return null.
 */
export function resolveMentionRef(
  match: Pick<MentionMatch, "text" | "identifier">,
  sources: MentionLookupSources,
): TaskMentionRef | null {
  const writtenUpper = match.text.toUpperCase();
  const idUpper = match.identifier.toUpperCase();
  let found: TaskMentionRef | undefined;

  if (sources.mentions && sources.mentions.length > 0) {
    found =
      sources.mentions.find((m) => m.text.toUpperCase() === writtenUpper) ??
      sources.mentions.find((m) => m.identifier.toUpperCase() === idUpper);
  }
  if (!found && sources.picked) {
    found = sources.picked.get(idUpper) ?? sources.picked.get(writtenUpper);
  }
  if (!found && sources.lookupTask) {
    found = sources.lookupTask(idUpper);
  }
  if (!found) return null;
  if (sources.sourceTaskId && found.id === sources.sourceTaskId) return null;
  return found;
}

/**
 * Maps an offset inside a markdown text node's raw source slice to the corresponding offset inside
 * the parsed `node.value` string (accounting for backslash escapes, CRLF, and HTML entities).
 */
export function mapSourceOffsetToValue(
  sourceSlice: string,
  nodeValue: string,
  sourceOffset: number,
  raw: string,
): number | null {
  if (sourceSlice === nodeValue) {
    return nodeValue.slice(sourceOffset, sourceOffset + raw.length) === raw ? sourceOffset : null;
  }
  let si = 0;
  let vi = 0;
  while (si < sourceOffset && vi <= nodeValue.length) {
    const sc = sourceSlice[si];
    const vc = nodeValue[vi];
    if (sc === vc) {
      si += 1;
      vi += 1;
      continue;
    }
    if (sc === "\\" && si + 1 < sourceSlice.length && sourceSlice[si + 1] === vc) {
      si += 2;
      vi += 1;
      continue;
    }
    if (sc === "\r" && sourceSlice[si + 1] === "\n" && vc === "\n") {
      si += 2;
      vi += 1;
      continue;
    }
    if (sc === "&") {
      const semi = sourceSlice.indexOf(";", si + 1);
      if (semi !== -1 && semi - si <= 16) {
        si = semi + 1;
        vi += 1;
        continue;
      }
    }
    si += 1;
  }
  if (nodeValue.slice(vi, vi + raw.length) === raw) return vi;
  return null;
}

export type MentionTrigger = {
  /** Index of the `@` character in the text. */
  at: number;
  /** Cursor index (end of the query). */
  end: number;
  /** Text typed after `@` up to the cursor. */
  query: string;
};

/** Whether the line at `offset` sits inside an unclosed fenced code block. */
function isInsideFencedCode(text: string, offset: number): boolean {
  let fence: { char: string; len: number } | null = null;
  let lineStart = 0;
  while (lineStart < offset) {
    const nl = text.indexOf("\n", lineStart);
    const lineEnd = nl === -1 || nl >= offset ? offset : nl;
    if (nl === -1 || nl >= offset) {
      // Cursor is on this line; only fenced if a previous line opened an unclosed fence.
      return fence !== null;
    }
    const line = text.slice(lineStart, lineEnd).replace(/\r$/, "");
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close && close[0] === fence.char && close.length >= fence.len) fence = null;
    } else {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (open) fence = { char: open[0] ?? "`", len: open.length };
    }
    lineStart = nl + 1;
  }
  return fence !== null;
}

/** Whether `offset` sits inside an unclosed inline backtick code span on its line. */
function isInsideInlineCode(lineBefore: string): boolean {
  let openRun = 0;
  let i = 0;
  while (i < lineBefore.length) {
    const ch = lineBefore[i];
    if (ch === "\\" && openRun === 0) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (lineBefore[i + run] === "`") run += 1;
      if (openRun === 0) openRun = run;
      else if (openRun === run) openRun = 0;
      i += run;
      continue;
    }
    i += 1;
  }
  return openRun > 0;
}

/**
 * Finds an active `@query` mention trigger immediately before `cursor`, or null when the cursor
 * is not in a mentionable position (middle of a word, escaped `\@`, inside code, leading or
 * repeated space, or past the max length).
 */
export function detectMentionTrigger(text: string, cursor: number): MentionTrigger | null {
  if (cursor <= 0 || cursor > text.length) return null;
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const linePrefix = text.slice(lineStart, cursor);
  const atInLine = linePrefix.lastIndexOf("@");
  if (atInLine < 0) return null;

  const at = lineStart + atInLine;
  const query = text.slice(at + 1, cursor);
  if (query.length > MAX_TRIGGER_QUERY) return null;
  if (query.length > 0 && (/^\s/.test(query) || /\s{2}/.test(query))) return null;

  const prev = at > 0 ? text[at - 1] : "";
  if (prev === "\\" || (prev && LETTER_OR_DIGIT.test(prev))) return null;

  if (isInsideInlineCode(text.slice(lineStart, at))) return null;
  if (isInsideFencedCode(text, at)) return null;

  return { at, end: cursor, query };
}

/** A space after a query that matched nothing closes the list so normal prose stays uninterrupted. */
export function shouldCloseOnSpace(query: string, matchCount: number): boolean {
  return /\s/.test(query) && matchCount === 0;
}

export type MentionRankable = {
  id: string;
  identifier: string;
  title: string | null;
  boardId: string;
  stageId: string | null;
  status: "open" | "done";
  updatedAt: string;
};

export type MentionRankOptions = {
  currentBoardId?: string;
  currentTaskId?: string;
  recentOrder?: ReadonlyMap<string, number>;
  limit?: number;
};

/**
 * Ranks candidate tasks for the `@` picker: palette match rank (id and title only), then tasks of
 * the current board, open before done, recently opened first, and most recently updated.
 */
export function rankMentionTasks<T extends MentionRankable>(
  tasks: readonly T[],
  query: string,
  options: MentionRankOptions = {},
): T[] {
  const { currentBoardId, currentTaskId, recentOrder, limit = 50 } = options;
  const trimmed = query.trim();
  const scored: Array<{ task: T; rank: number }> = [];

  for (const task of tasks) {
    if (currentTaskId && task.id === currentTaskId) continue;
    if (!trimmed) {
      scored.push({ task, rank: 0 });
      continue;
    }
    const rank = rankTask(
      {
        identifier: task.identifier,
        title: task.title,
        status: task.status,
        updatedAt: task.updatedAt,
      },
      trimmed,
    );
    if (rank !== null) scored.push({ task, rank });
  }

  const recentRank = (id: string) => recentOrder?.get(id) ?? Number.MAX_SAFE_INTEGER;
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(b.task.boardId === currentBoardId) - Number(a.task.boardId === currentBoardId) ||
      Number(a.task.status === "done") - Number(b.task.status === "done") ||
      recentRank(a.task.id) - recentRank(b.task.id) ||
      (b.task.updatedAt ?? "").localeCompare(a.task.updatedAt ?? "") ||
      a.task.identifier.localeCompare(b.task.identifier),
  );

  return scored.slice(0, limit).map((entry) => entry.task);
}
