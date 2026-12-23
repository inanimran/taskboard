import type { TaskActivityEntry } from "@taskboard/client";

export type LineChange = { kind: "added" | "removed"; text: string };

/** Lines of a text in the editor's own line model. */
const splitLines = (text: string) => text.split(/\r\n?|\n/);

/** Comparing every pair of lines gets slow for huge rewrites; those read as all removed, all added. */
const MAX_PAIRS = 250_000;

/**
 * For each line of `to`, the index of the line of `from` it is matched with, or -1 when it was added.
 * The matching is the longest common subsequence, trimmed at both ends first.
 */
export function alignLines(from: readonly string[], to: readonly string[]): Int32Array {
  const match = new Int32Array(to.length).fill(-1);
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) {
    match[head] = head;
    head += 1;
  }
  let tail = 0;
  while (tail < from.length - head && tail < to.length - head && from.at(-1 - tail) === to.at(-1 - tail)) {
    match[to.length - 1 - tail] = from.length - 1 - tail;
    tail += 1;
  }
  const before = from.slice(head, from.length - tail);
  const after = to.slice(head, to.length - tail);
  if (before.length * after.length > MAX_PAIRS) return match;
  const common = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
  const get = (row: number, column: number) => common[row]?.[column] ?? 0;
  for (let row = before.length - 1; row >= 0; row -= 1) {
    const line = common[row];
    for (let column = after.length - 1; line && column >= 0; column -= 1) {
      line[column] =
        before[row] === after[column]
          ? get(row + 1, column + 1) + 1
          : Math.max(get(row + 1, column), get(row, column + 1));
    }
  }
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      match[head + j] = head + i;
      i += 1;
      j += 1;
    } else if (get(i + 1, j) >= get(i, j + 1)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return match;
}

/** Moves marks on lines of `from` to the matching lines of `to`; added lines are unmarked. */
export function mapLineMarks(
  from: readonly string[],
  marks: readonly boolean[],
  to: readonly string[],
): boolean[] {
  const match = alignLines(from, to);
  return to.map((_line, index) => {
    const source = match[index] ?? -1;
    return source >= 0 ? Boolean(marks[source]) : false;
  });
}

/** The lines that differ between two texts, in reading order. */
export function changedLines(from: string, to: string): LineChange[] {
  const a = splitLines(from);
  const b = splitLines(to);
  const match = alignLines(a, b);
  const kept = new Set<number>();
  for (const source of match) if (source >= 0) kept.add(source);
  const out: LineChange[] = [];
  const add = (kind: LineChange["kind"], text = "") => {
    if (text.trim()) out.push({ kind, text });
  };
  let source = 0;
  for (let index = 0; index < b.length; index += 1) {
    const matched = match[index] ?? -1;
    let limit = matched;
    if (matched < 0) {
      let next = index + 1;
      while (next < b.length && (match[next] ?? -1) < 0) next += 1;
      limit = next < b.length ? (match[next] ?? a.length) : a.length;
    }
    while (source < limit) {
      if (!kept.has(source)) add("removed", a[source]);
      source += 1;
    }
    if (matched < 0) add("added", b[index]);
    else source = matched + 1;
  }
  while (source < a.length) {
    if (!kept.has(source)) add("removed", a[source]);
    source += 1;
  }
  return out;
}

/** The lines agents added after `since`, as line numbers (1-based) of `text`. */
export type NoteMarks = { text: string; lines: ReadonlySet<number> };

/** Maps marks on line numbers of `fromText` onto the matching lines of `toText`. */
export function mapMarkedLines(
  fromText: string,
  lines: ReadonlySet<number>,
  toText: string,
): ReadonlySet<number> {
  if (lines.size === 0 || fromText === toText) return lines;
  const from = splitLines(fromText);
  const to = splitLines(toText);
  const marks = from.map((_line, index) => lines.has(index + 1));
  const moved = mapLineMarks(from, marks, to);
  return new Set(moved.flatMap((marked, index) => (marked ? [index + 1] : [])));
}

/** The lines agents wrote into the notes after `since` that are still theirs. Entries come newest first. */
export function agentNoteLines(entries: readonly TaskActivityEntry[], since: string): NoteMarks {
  let version: string[] | null = null;
  let marks: boolean[] = [];
  for (const { at, actor, details } of [...entries].reverse()) {
    if (at <= since) continue;
    const notes = (details as { changes?: { notes?: { from?: unknown; to?: unknown } } } | null)?.changes
      ?.notes;
    if (!notes) continue;
    const from = splitLines(String(notes.from ?? ""));
    const to = splitLines(String(notes.to ?? ""));
    if (version && (version.length !== from.length || version.some((line, i) => line !== from[i]))) {
      marks = mapLineMarks(version, marks, from);
    }
    const match = alignLines(from, to);
    const isAgent = Boolean(actor?.startsWith("token:"));
    marks = to.map((line, index) => {
      const source = match[index] ?? -1;
      if (source >= 0) return Boolean(marks[source]);
      const trimmed = line.trim();
      // A code fence or a rule is the same everywhere, so it can't tell which lines are new.
      return isAgent && /[\p{L}\p{N}]/u.test(trimmed);
    });
    version = to;
  }
  if (!version) return { text: "", lines: new Set() };
  const text = version.join("\n");
  return {
    text,
    lines: new Set(marks.flatMap((marked, index) => (marked ? [index + 1] : []))),
  };
}
