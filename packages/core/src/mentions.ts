/**
 * Pure mention finding shared by the server (storing `task_mentions`) and the browser (drawing
 * inline mention links). A mention is `@KEY-N` in markdown text, outside code spans, fenced and
 * indented code, link texts and targets, escaped `\@`, mail addresses and words.
 */

export type MentionMatch = {
  /** Start offset of the `@` in the source text. */
  start: number;
  /** End offset just after the identifier. */
  end: number;
  /** The identifier exactly as written, without `@` (e.g. `web-12`). */
  text: string;
  /** The whole matched token including `@` (e.g. `@web-12`). */
  raw: string;
  /** Uppercase board key. */
  key: string;
  /** Task number without leading zeros. */
  number: number;
  /** Canonical uppercase identifier (e.g. `WEB-12`). */
  identifier: string;
};

const MENTION_RE = /@([A-Za-z][A-Za-z0-9]{1,4})-0*([1-9]\d{0,5})/y;
const AUTOLINK_RE = /<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*|[^<>\s@]+@[^<>\s]+)>/y;
const BARE_URL_RE = /(?:https?:\/\/|www\.)[^\s<>()]+/y;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const WORD_CHAR = /[\p{L}\p{N}_]/u;

function fenceOf(line: string): { char: string; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  const run = m?.[1];
  if (!run) return null;
  return { char: run[0] ?? "`", len: run.length };
}

function isFenceClose(line: string, fence: { char: string; len: number }): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  const run = m?.[1];
  return Boolean(run && run[0] === fence.char && run.length >= fence.len);
}

function columnsOf(text: string, start = 0): number {
  let col = start;
  for (const ch of text) {
    if (ch === " ") col += 1;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

function leadingColumns(line: string): number {
  return columnsOf(line);
}

function listItemTextColumn(line: string): number | null {
  const m = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+)/.exec(line);
  if (!m) return null;
  const marker = m[2] ?? "";
  const sep = m[3] ?? "";
  const markerStart = columnsOf(m[1] ?? "");
  const afterMarker = markerStart + marker.length;
  return columnsOf(sep, afterMarker);
}

/** Marks block ranges (fenced code, indented code, reference definitions) as skipped. */
function markBlocks(text: string, mask: Uint8Array): void {
  let fence: { char: string; len: number } | null = null;
  let indented = false;
  let prevBlankOrStart = true;
  let listColumn: number | null = null;
  let lineStart = 0;
  const len = text.length;
  while (lineStart <= len) {
    const nl = text.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? len : nl;
    const next = nl === -1 ? len + 1 : nl + 1;
    const rawLine = text.slice(lineStart, lineEnd).replace(/\r$/, "");
    const markLine = () => {
      for (let p = lineStart; p < next && p < len; p++) mask[p] = 1;
    };
    if (fence) {
      markLine();
      if (isFenceClose(rawLine, fence)) {
        fence = null;
        prevBlankOrStart = true;
        indented = false;
        listColumn = null;
      }
      if (nl === -1) break;
      lineStart = next;
      continue;
    }
    const blank = rawLine.trim() === "";
    if (blank) {
      if (indented) markLine();
      prevBlankOrStart = true;
      if (nl === -1) break;
      lineStart = next;
      continue;
    }
    const opened = fenceOf(rawLine);
    if (opened) {
      markLine();
      fence = opened;
      indented = false;
      prevBlankOrStart = false;
      listColumn = null;
      if (nl === -1) break;
      lineStart = next;
      continue;
    }
    const indent = leadingColumns(rawLine);
    const codeIndent = listColumn === null ? 4 : listColumn + 4;
    if ((indented || prevBlankOrStart) && indent >= codeIndent) {
      markLine();
      indented = true;
      prevBlankOrStart = false;
      if (nl === -1) break;
      lineStart = next;
      continue;
    }
    indented = false;
    const itemColumn = listItemTextColumn(rawLine);
    if (itemColumn !== null) {
      listColumn = itemColumn;
    } else if (listColumn !== null && indent < listColumn) {
      listColumn = null;
    }
    if (/^ {0,3}\[[^\]\n]+\]:/.test(rawLine)) {
      markLine();
      prevBlankOrStart = false;
      if (nl === -1) break;
      lineStart = next;
      continue;
    }
    prevBlankOrStart = false;
    if (nl === -1) break;
    lineStart = next;
  }
}

/** Pair matching `[`/`]` and `(`/`)` in linear time, ignoring escaped characters and masked blocks. */
function pairBrackets(text: string, mask: Uint8Array): { square: Int32Array; round: Int32Array } {
  const len = text.length;
  const square = new Int32Array(len).fill(-1);
  const round = new Int32Array(len).fill(-1);
  const squareStack: number[] = [];
  const roundStack: number[] = [];
  let i = 0;
  while (i < len) {
    if (mask[i]) {
      i += 1;
      continue;
    }
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") squareStack.push(i);
    else if (ch === "]") {
      const open = squareStack.pop();
      if (open !== undefined) {
        square[open] = i;
        square[i] = open;
      }
    } else if (ch === "(") roundStack.push(i);
    else if (ch === ")") {
      const open = roundStack.pop();
      if (open !== undefined) {
        round[open] = i;
        round[i] = open;
      }
    }
    i += 1;
  }
  return { square, round };
}

/**
 * Finds mention syntax in markdown text in document order. Linear in the text length; returns
 * positions so a client can replace exactly those ranges when rendering.
 */
export function findMentions(text: string): MentionMatch[] {
  const out: MentionMatch[] = [];
  if (!text.includes("@")) return out;
  const len = text.length;
  const mask = new Uint8Array(len);
  markBlocks(text, mask);
  const pairs = pairBrackets(text, mask);

  let i = 0;
  while (i < len) {
    if (mask[i]) {
      i += 1;
      continue;
    }
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (text[i + run] === "`") run += 1;
      let j = i + run;
      let closed = -1;
      while (j < len) {
        if (text[j] === "`") {
          let other = 1;
          while (text[j + other] === "`") other += 1;
          if (other === run) {
            closed = j + other;
            break;
          }
          j += other;
        } else {
          j += 1;
        }
      }
      i = closed === -1 ? i + run : closed;
      continue;
    }
    if (ch === "[" || (ch === "!" && text[i + 1] === "[")) {
      const open = ch === "!" ? i + 1 : i;
      const close = pairs.square[open] ?? -1;
      if (close !== -1) {
        const after = close + 1;
        if (text[after] === "(") {
          const end = pairs.round[after] ?? -1;
          if (end !== -1) {
            i = end + 1;
            continue;
          }
        } else if (text[after] === "[") {
          const end = pairs.square[after] ?? -1;
          if (end !== -1) {
            i = end + 1;
            continue;
          }
        }
      }
      i += 1;
      continue;
    }
    if (ch === "<") {
      AUTOLINK_RE.lastIndex = i;
      const match = AUTOLINK_RE.exec(text);
      if (match) {
        i = AUTOLINK_RE.lastIndex;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "h" || ch === "w") {
      BARE_URL_RE.lastIndex = i;
      const match = BARE_URL_RE.exec(text);
      if (match) {
        i = BARE_URL_RE.lastIndex;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "@") {
      const prev = i > 0 ? text[i - 1] : "";
      if (prev && LETTER_OR_DIGIT.test(prev)) {
        i += 1;
        continue;
      }
      MENTION_RE.lastIndex = i;
      const match = MENTION_RE.exec(text);
      if (match) {
        const end = MENTION_RE.lastIndex;
        const next = text[end] ?? "";
        const afterNext = text[end + 1] ?? "";
        if ((next && WORD_CHAR.test(next)) || (next === "-" && afterNext && WORD_CHAR.test(afterNext))) {
          i += 1;
          continue;
        }
        const rawKey = match[1] ?? "";
        const rawNumber = match[2] ?? "";
        const key = rawKey.toUpperCase();
        const number = Number(rawNumber);
        const raw = text.slice(i, end);
        out.push({
          start: i,
          end,
          text: text.slice(i + 1, end),
          raw,
          key,
          number,
          identifier: `${key}-${number}`,
        });
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return out;
}
