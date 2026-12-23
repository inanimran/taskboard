/**
 * Smart quick add: pulls a due date, time, priority, labels, board and recurrence out of a one-line
 * task title ("Pay rent tomorrow 9am !high #bills +HOME every month"). Pure and synchronous, so it can
 * run on every keystroke. A backslash before a token keeps it literal ("\tomorrow").
 */
import { addDays, dayKey, isDateString, parseRecurrence, zonedTimeToUtc } from "@taskboard/core/browser";
import { nextWeekDay, safeTimezone } from "./date";

export type QuickAddPriority = "low" | "normal" | "high";
export type QuickAddTokenKind = "date" | "time" | "priority" | "label" | "board" | "recurrence";

export type QuickAddToken = {
  kind: QuickAddTokenKind;
  text: string;
  start: number;
  end: number;
  /** Date: YYYY-MM-DD; time: HH:MM; priority; label or board id; recurrence rule. */
  value: string;
};

/** A `#word` that names no label on the target board; it stays in the title. */
export type UnknownLabel = { name: string; start: number; end: number };

export type QuickAddBoard = { id: string; key: string; name: string };
export type QuickAddLabel = { id: string; name: string; boardId: string };

export type QuickAddOptions = {
  tz: string;
  now?: Date;
  boards?: QuickAddBoard[];
  /** Labels of any boards; only those of the target board are matched. */
  labels?: QuickAddLabel[];
  /** Board used when the text names none. */
  defaultBoardId?: string;
  /** Fixes the board: a `+BOARD` token is still removed from the title but not applied. */
  lockedBoardId?: string;
};

export type QuickAddResult = {
  title: string;
  /** All-day `YYYY-MM-DD`, or a UTC ISO instant when a time was given. */
  due?: string;
  priority?: QuickAddPriority;
  labelNames: string[];
  labelIds: string[];
  boardKey?: string;
  boardId?: string;
  /** A `+BOARD` token was typed where the board is locked. */
  boardIgnored: boolean;
  recurrence?: string;
  tokens: QuickAddToken[];
  unknownLabels: UnknownLabel[];
};

type Ctx = { today: string; tz: string; now: Date };
type Hit = { kind: QuickAddTokenKind; length: number; value: string };
type Prev = { kind: QuickAddTokenKind; gap: string };
type Matcher = (rest: string, ctx: Ctx, prev?: Prev) => Hit | null;

/** A token must end at whitespace, the end of the text or trailing punctuation. */
const END = "(?=$|\\s|[,.;:!?)])";
const AT_END = new RegExp(`^${END}`);

/** Maps every spelling in group `i` to `i + offset`: ["sun sunday", ...] -> { sun: 0, sunday: 0 }. */
function spellings(groups: string[], offset = 0): Record<string, number> {
  return Object.fromEntries(groups.flatMap((g, i) => g.split(" ").map((w) => [w, i + offset])));
}

const WEEKDAYS = spellings([
  "sun sunday",
  "mon monday",
  "tue tues tuesday",
  "wed wednesday",
  "thu thur thurs thursday",
  "fri friday",
  "sat saturday",
]);
const MONTHS = spellings(
  [
    "jan january",
    "feb february",
    "mar march",
    "apr april",
    "may",
    "jun june",
    "jul july",
    "aug august",
    "sep sept september",
    "oct october",
    "nov november",
    "dec december",
  ],
  1,
);
const PRIORITIES: Record<string, QuickAddPriority> = {
  "!high": "high",
  "!h": "high",
  p1: "high",
  "!normal": "normal",
  "!n": "normal",
  p2: "normal",
  "!low": "low",
  "!l": "low",
  p3: "low",
};
const RECURRENCE_UNITS: Record<string, string> = {
  day: "daily",
  weekday: "weekdays",
  week: "weekly",
  month: "monthly",
  year: "yearly",
};

/** A regex alternation of the keys, longest first so "tues" beats "tue". */
const alt = (words: Record<string, unknown>) =>
  Object.keys(words)
    .sort((a, b) => b.length - a.length)
    .join("|");
/** "sun" and "sat" are ordinary words too, so on their own they are no dates. */
const AMBIGUOUS_WEEKDAYS = "sun|sat";
const WEEKDAY_ALT = alt(WEEKDAYS)
  .split("|")
  .filter((word) => !AMBIGUOUS_WEEKDAYS.split("|").includes(word))
  .join("|");
const MONTH_ALT = alt(MONTHS);
const WEEKDAY_RECURRENCE_ALT = alt(WEEKDAYS);
const WEEKDAY_RECURRENCE = new RegExp(`^every\\s+(${WEEKDAY_RECURRENCE_ALT})${END}`, "i");
const WEEKDAY_RECURRENCE_TEXT = new RegExp(`^every\\s+(${WEEKDAY_RECURRENCE_ALT})$`, "i");
const TIME_CORE = "\\d{1,2}(?::\\d{2})? ?(?:am|pm)|\\d{1,2}:\\d{2}|\\d{4}";
const TIME_SOURCE = `(?:at )?(?:${TIME_CORE})`;
const LIST_AFTER_WEEKDAY = new RegExp(
  `^(?:\\s+${TIME_SOURCE})?\\s*(?:,|\\band\\b|\\bor\\b)\\s*(?:${WEEKDAY_RECURRENCE_ALT})${END}`,
  "i",
);
const isWeeks = (unit: string | undefined) => Boolean(unit?.toLowerCase().startsWith("week"));

const WEEKDAY_ANY_ALT = alt(WEEKDAYS);
const RAW_TIME = `(?:at )?(?:${TIME_CORE})`;
const RAW_DATE =
  `\\b(?:${MONTH_ALT})\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b` +
  `|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_ALT})(?:\\s+\\d{4})?\\b` +
  `|\\b\\d{4}-\\d{2}-\\d{2}\\b`;
const RANGE_JOIN = "(?:\\s*(?:\\b(?:to|through|until|till|and|or)\\b|[-–—,&])\\s*)";
const RANGE_PATTERNS = [
  new RegExp(
    `\\b(?:every\\s+)?(?:${WEEKDAY_ANY_ALT})\\b(?:\\s+${RAW_TIME})?${RANGE_JOIN}\\b(?:${WEEKDAY_ANY_ALT})\\b`,
    "gi",
  ),
  new RegExp(`\\b${RAW_TIME}${RANGE_JOIN}${RAW_TIME}\\b`, "gi"),
  new RegExp(`(?:${RAW_DATE})${RANGE_JOIN}(?:${RAW_DATE})`, "gi"),
  new RegExp(`\\bevery\\s+other\\s+(?:${WEEKDAY_ANY_ALT})\\b`, "gi"),
  /\b(?:black|good)\s+friday\b/gi,
];

/** Spans of ranges, lists and names whose words must not become tokens. */
function blockedSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const re of RANGE_PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (!m[0]) re.lastIndex++;
      else spans.push([m.index, m.index + m[0].length]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged;
}

const LEADING_WORDS = new Set(["due", "by", "for", "before", "until", "till", "from", "starting"]);
const CONDITIONAL_LEAD = new Set(["for", "before", "until", "till", "from", "starting"]);
const DUE_BLOCKERS = new Set([
  "is",
  "are",
  "was",
  "were",
  "am",
  "when",
  "what's",
  "whats",
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "it's",
  "that's",
  "i'm",
  "you're",
  "we're",
  "they're",
  "how's",
  "who's",
  "where's",
]);

type BeforeWord = { start: number; word: string };

/** The word right before `pos`, if it is separated by whitespace and short enough to matter. */
function wordBefore(text: string, pos: number): BeforeWord | null {
  let i = pos;
  while (i > 0 && /\s/.test(text[i - 1] ?? "")) i--;
  if (i === pos) return null;
  const end = i;
  const limit = Math.max(0, end - 16);
  while (i > limit && /[A-Za-z0-9'’]/.test(text[i - 1] ?? "")) i--;
  if (i > 0 && /[A-Za-z0-9'’]/.test(text[i - 1] ?? "")) return null;
  if (i === end) return null;
  return { start: i, word: text.slice(i, end).toLowerCase().replace(/’/g, "'") };
}

/** Leading words directly before a token, longest phrase first. */
function leadCandidates(text: string, pos: number): Array<{ start: number; base: string }> {
  const first = wordBefore(text, pos);
  if (!first) return [];
  const out: Array<{ start: number; base: string }> = [];
  if (first.word === "by" || first.word === "on") {
    const second = wordBefore(text, first.start);
    if (second?.word === "due") out.push({ start: second.start, base: "due" });
  }
  if (LEADING_WORDS.has(first.word)) out.push({ start: first.start, base: first.word });
  return out;
}

function dueStays(text: string, pos: number): boolean {
  let p = pos;
  for (let n = 0; n < 4; n++) {
    const word = wordBefore(text, p);
    if (!word) return false;
    if (DUE_BLOCKERS.has(word.word)) return true;
    p = word.start;
  }
  return false;
}

function weekdayRecurrence(rest: string): Hit | null {
  const m = WEEKDAY_RECURRENCE.exec(rest);
  if (!m) return null;
  const after = rest.slice(m[0].length);
  if (LIST_AFTER_WEEKDAY.test(after)) return null;
  return { kind: "recurrence", length: m[0].length, value: "weekly" };
}

/** Builds a matcher from an anchored, case-insensitive pattern. */
function rule(
  kind: QuickAddTokenKind,
  source: string,
  value: (m: RegExpExecArray, ctx: Ctx) => string | null,
): Matcher {
  const re = new RegExp(`^(?:${source})${END}`, "i");
  return (rest, ctx) => {
    const m = re.exec(rest);
    if (!m) return null;
    const v = value(m, ctx);
    return v === null ? null : { kind, length: m[0].length, value: v };
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const nextWeekday = (name: string, today: string) => {
  const target = WEEKDAYS[name.toLowerCase()] ?? 0;
  return addDays(today, (target - weekdayOf(today) + 7) % 7 || 7);
};

/** The next `month`/`day` on or after today; `year` pins it. Null for impossible days. */
function monthDay(month: number, day: number, year: string | undefined, today: string): string | null {
  const thisYear = Number(today.slice(0, 4));
  const build = (y: number) => `${y}-${pad(month)}-${pad(day)}`;
  if (year) return isDateString(build(Number(year))) ? build(Number(year)) : null;
  const candidate = build(thisYear);
  if (isDateString(candidate) && candidate >= today) return candidate;
  return isDateString(build(thisYear + 1)) ? build(thisYear + 1) : null;
}

/** 12- or 24-hour clock parts to `HH:MM`, or null when out of range. */
function clock(hour: string, minute: string | undefined, meridiem: string | undefined): string | null {
  let h = Number(hour);
  const m = minute ? Number(minute) : 0;
  if (m > 59) return null;
  if (meridiem) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (meridiem.toLowerCase().startsWith("p") ? 12 : 0);
  } else if (h > 23) return null;
  return `${pad(h)}:${pad(m)}`;
}

const TIME_TEXT =
  /^(?:at\s+)?(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?m\.?|p\.?m\.?)|(\d{1,2}):(\d{2})|(\d{2})(\d{2}))$/i;
const TIME_DOT_TEXT =
  /^(?:at\s+)?(?:(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.?m\.?|p\.?m\.?)|(\d{1,2})[:.](\d{2})|(\d{2})(\d{2}))$/i;

/**
 * Parses one time the ways people type it: "3pm", "3:30 pm", "15:30", "1530" (with an optional
 * leading "at"). Returns the wall clock as `HH:MM`, or null when it is not a real time. The time
 * field also accepts a dot separator ("17.30") with `allowDot`, which quick add must not.
 */
export function parseTimeText(text: string, { allowDot = false } = {}): string | null {
  const value = text.trim();
  if (!value) return null;
  const m = (allowDot ? TIME_DOT_TEXT : TIME_TEXT).exec(value);
  if (!m) return null;
  if (m[1] !== undefined) return clock(m[1], m[2], m[3]);
  if (m[4] !== undefined) return clock(m[4], m[5], undefined);
  return clock(m[6] ?? "", m[7], undefined);
}

const DATE_RULES: Matcher[] = [
  rule("date", "(?:the )?day after tomorrow", (_m, c) => addDays(c.today, 2)),
  rule("date", "today|tod", (_m, c) => c.today),
  rule("date", "tomorrow|tmrw|tmr", (_m, c) => addDays(c.today, 1)),
  rule("date", "next week", (_m, c) => nextWeekDay(c.tz, c.now)),
  rule("date", "in (\\d{1,3}) (days?|weeks?)", (m, c) =>
    addDays(c.today, Number(m[1]) * (isWeeks(m[2]) ? 7 : 1)),
  ),
  rule(
    "date",
    `(?:on )?(?:(?:next|this) )?(${WEEKDAY_ALT})|(?:on next|on|next|this) (${AMBIGUOUS_WEEKDAYS})`,
    (m, c) => nextWeekday((m[1] ?? m[2] ?? "").toLowerCase(), c.today),
  ),
  rule("date", `(?:on )?(${MONTH_ALT}) (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?`, (m, c) =>
    monthDay(MONTHS[(m[1] ?? "").toLowerCase()] ?? 0, Number(m[2]), m[3], c.today),
  ),
  rule("date", `(?:on )?(\\d{1,2})(?:st|nd|rd|th)? (${MONTH_ALT})(?: (\\d{4}))?`, (m, c) =>
    monthDay(MONTHS[(m[2] ?? "").toLowerCase()] ?? 0, Number(m[1]), m[3], c.today),
  ),
  rule("date", "\\d{4}-\\d{2}-\\d{2}", (m) => (isDateString(m[0]) ? m[0] : null)),
];

const TIME_RE = new RegExp(`^(at )?(?:${TIME_CORE})${END}`, "i");
const timeMatcher: Matcher = (rest, _ctx, prev) => {
  const m = TIME_RE.exec(rest);
  if (!m) return null;
  const text = m[0];
  const value = parseTimeText(text);
  if (!value) return null;
  if (!m[1] && /^\d{4}$/.test(text)) {
    const allowed =
      prev && (prev.kind === "date" || prev.kind === "recurrence") && /^\s*,?\s*$/.test(prev.gap);
    if (!allowed) return null;
  }
  return { kind: "time", length: text.length, value };
};
const TIME_RULES: Matcher[] = [timeMatcher];

const OTHER_RULES: Matcher[] = [
  rule("priority", alt(PRIORITIES), (m) => PRIORITIES[m[0].toLowerCase()] ?? null),
  rule(
    "recurrence",
    "every (day|weekday|week|month|year)",
    (m) => RECURRENCE_UNITS[(m[1] ?? "").toLowerCase()] ?? null,
  ),
  weekdayRecurrence,
  rule("recurrence", "every (\\d{1,3}) (days?|weeks?)", (m) => {
    try {
      return parseRecurrence(`every ${m[1]} ${isWeeks(m[2]) ? "weeks" : "days"}`);
    } catch {
      return null;
    }
  }),
];

/** Longest `prefix + name` at the start of `rest`, matching names case-insensitively. */
function namedHit<T extends { id: string }>(
  rest: string,
  prefix: string,
  items: T[],
  names: (item: T) => string[],
): { item: T; length: number } | null {
  if (!rest.startsWith(prefix)) return null;
  const lower = rest.toLowerCase();
  let best: { item: T; length: number } | null = null;
  for (const item of items) {
    for (const name of names(item)) {
      const length = prefix.length + name.length;
      if (!name || (best && best.length >= length)) continue;
      if (lower.startsWith(name.toLowerCase(), prefix.length) && AT_END.test(rest.slice(length))) {
        best = { item, length };
      }
    }
  }
  return best;
}

type Probe = (rest: string, start: number, escaped: boolean, prev?: Prev) => Hit | null;

/** Word starts: index 0 or right after whitespace. */
function* wordStarts(text: string): Generator<number> {
  for (let i = 0; i < text.length; i++) {
    if (!/\s/.test(text[i] ?? "") && (i === 0 || /\s/.test(text[i - 1] ?? ""))) yield i;
  }
}

/**
 * Walks the text once, offering each word start to `probe`. A word that starts with a backslash and
 * would otherwise match is escaped: the backslash is dropped and the match kept as title text.
 * `probe` must only record side effects when `escaped` is false.
 */
function scan(text: string, probe: Probe) {
  const hits: Array<Hit & { start: number }> = [];
  const escapes: number[] = [];
  let skipUntil = 0;
  for (const i of wordStarts(text)) {
    if (i < skipUntil) continue;
    const last = hits[hits.length - 1];
    const prev = last ? { kind: last.kind, gap: text.slice(last.start + last.length, i) } : undefined;
    if (text[i] === "\\") {
      const escaped = probe(text.slice(i + 1), i + 1, true, prev);
      if (escaped) {
        escapes.push(i);
        skipUntil = i + 1 + escaped.length;
      }
      continue;
    }
    const hit = probe(text.slice(i), i, false, prev);
    if (hit) {
      hits.push({ ...hit, start: i });
      skipUntil = i + hit.length;
    }
  }
  return { hits, escapes };
}

const boardHit = (rest: string, boards: QuickAddBoard[]) =>
  namedHit(rest, "+", boards, (b) => [b.key, b.name]);
const UNKNOWN_LABEL = new RegExp(`^#(\\p{L}[\\p{L}\\p{N}_-]*)${END}`, "u");
const RULES = [...DATE_RULES, ...TIME_RULES, ...OTHER_RULES];

export function parseQuickAdd(text: string, options: QuickAddOptions): QuickAddResult {
  const tz = safeTimezone(options.tz);
  const now = options.now ?? new Date();
  const ctx: Ctx = { today: dayKey(now, tz), tz, now };
  const boards = options.boards ?? [];

  const blocked = blockedSpans(text);
  const blocker = () => {
    let index = 0;
    return (start: number) => {
      while (blocked[index] && (blocked[index]?.[1] ?? 0) <= start) index++;
      const span = blocked[index];
      return Boolean(span && span[0] <= start && start < span[1]);
    };
  };

  // Pass 1: the board decides which labels can match.
  const isBlocked1 = blocker();
  const firstBoard = scan(text, (rest, start) => {
    if (isBlocked1(start)) return null;
    const hit = boardHit(rest, boards);
    return hit ? { kind: "board", length: hit.length, value: hit.item.id } : null;
  }).hits[0];
  const typedBoard = boards.find((b) => b.id === firstBoard?.value);
  const boardIgnored = Boolean(typedBoard && options.lockedBoardId);
  const targetBoardId = options.lockedBoardId ?? typedBoard?.id ?? options.defaultBoardId;
  const labels = (options.labels ?? []).filter((l) => !targetBoardId || l.boardId === targetBoardId);

  // Pass 2: every family. Labels repeat; the first date, time, priority, board and recurrence win.
  const taken = new Set<QuickAddTokenKind>();
  const unknownLabels: UnknownLabel[] = [];
  const accept = (hit: Hit, escaped: boolean): Hit | null => {
    if (escaped || hit.kind === "label") return hit;
    if (taken.has(hit.kind)) return null;
    taken.add(hit.kind);
    return hit;
  };
  const isBlocked2 = blocker();
  const scanned = scan(text, (rest, start, escaped, prev) => {
    if (isBlocked2(start)) return null;
    const label = namedHit(rest, "#", labels, (l) => [l.name]);
    if (label) return accept({ kind: "label", length: label.length, value: label.item.id }, escaped);
    const board = boardHit(rest, boards);
    if (board) return accept({ kind: "board", length: board.length, value: board.item.id }, escaped);
    const unknown = UNKNOWN_LABEL.exec(rest);
    if (unknown?.[1]) {
      if (!escaped) unknownLabels.push({ name: unknown[1], start, end: start + unknown[0].length });
      return null;
    }
    const isFirstWord = text.slice(0, start).trim() === "";
    for (const matcher of RULES) {
      const hit = matcher(rest, ctx, prev);
      // "P1 outage" is a title about a P1.
      if (isFirstWord && hit?.kind === "priority" && !rest.startsWith("!")) continue;
      const accepted = hit && accept(hit, escaped);
      if (accepted) return accepted;
    }
    return null;
  });
  const hits = scanned.hits;
  const escapes = [...scanned.escapes];

  // Leading words join their date or time token; process right to left so suffix conditions see
  // the tokens after them. `maxBad` is the last non-punctuation character not in a later token.
  const isBad = (ch: string) => !/[\s\p{P}]/u.test(ch);
  let maxBad = -1;
  const markUncovered = (from: number, to: number) => {
    for (let p = to - 1; p >= from; p--) {
      if (isBad(text[p] ?? "")) {
        if (p > maxBad) maxBad = p;
        break;
      }
    }
  };
  let scanPtr = text.length;
  const keptHits: Array<Hit & { start: number }> = [];
  for (let k = hits.length - 1; k >= 0; k--) {
    const hit = hits[k];
    if (!hit) continue;
    const end = hit.start + hit.length;
    if (end < scanPtr) markUncovered(end, scanPtr);
    let newStart = hit.start;
    for (const lead of leadCandidates(text, hit.start)) {
      if (lead.base === "due" && dueStays(text, lead.start)) continue;
      if (CONDITIONAL_LEAD.has(lead.base) && maxBad >= end) continue;
      newStart = lead.start;
      break;
    }
    if (newStart < hit.start && text[newStart - 1] === "\\") {
      escapes.push(newStart - 1);
      markUncovered(newStart, end);
      scanPtr = newStart;
      continue;
    }
    hit.start = newStart;
    hit.length = end - newStart;
    keptHits.push(hit);
    scanPtr = newStart;
  }
  keptHits.reverse();

  const tokens: QuickAddToken[] = keptHits.map((h) => ({
    kind: h.kind,
    text: text.slice(h.start, h.start + h.length),
    start: h.start,
    end: h.start + h.length,
    value: h.value,
  }));
  const tokenValue = (kind: QuickAddTokenKind) => tokens.find((t) => t.kind === kind)?.value;
  const labelIds = [...new Set(tokens.filter((t) => t.kind === "label").map((t) => t.value))];
  const recurrence = tokenValue("recurrence");
  const recurrenceText = tokens.find((t) => t.kind === "recurrence")?.text;
  const weekdayMatch = recurrenceText ? WEEKDAY_RECURRENCE_TEXT.exec(recurrenceText) : null;
  const recurrenceDate = weekdayMatch ? nextWeekday(weekdayMatch[1] ?? "", ctx.today) : undefined;

  return {
    title: buildTitle(text, tokens, escapes),
    due: resolveDue(tokenValue("date"), tokenValue("time"), Boolean(recurrence), ctx, recurrenceDate),
    priority: tokenValue("priority") as QuickAddPriority | undefined,
    labelNames: labelIds.map((id) => labels.find((l) => l.id === id)?.name ?? ""),
    labelIds,
    boardKey: boardIgnored ? undefined : typedBoard?.key,
    boardId: boardIgnored ? undefined : typedBoard?.id,
    boardIgnored,
    recurrence,
    tokens,
    unknownLabels,
  };
}

/** A time alone means today, or tomorrow once it has passed; a recurrence alone starts on its day or today. */
function resolveDue(
  date: string | undefined,
  time: string | undefined,
  recurring: boolean,
  { today, tz, now }: Ctx,
  recurrenceDate: string | undefined,
): string | undefined {
  const day = date ?? recurrenceDate;
  if (!time) return day ?? (recurring ? today : undefined);
  const at = zonedTimeToUtc(day ?? today, time, tz);
  if (!day && at.getTime() <= now.getTime()) return zonedTimeToUtc(addDays(today, 1), time, tz).toISOString();
  return at.toISOString();
}

/**
 * Cuts tokens (leaving a marker) and escape backslashes (leaving nothing), tidies punctuation
 * left behind by a cut, then collapses whitespace.
 */
function buildTitle(text: string, tokens: QuickAddToken[], escapes: number[]): string {
  const CUT = "\uE000";
  const cuts = [
    ...tokens.map((t) => ({ start: t.start, end: t.end, with: CUT })),
    ...escapes.map((i) => ({ start: i, end: i + 1, with: "" })),
  ].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const cut of cuts) {
    out += text.slice(cursor, cut.start) + cut.with;
    cursor = cut.end;
  }
  out = `${out}${text.slice(cursor)}`.replace(/\s+/g, " ").trim();
  out = out
    .replace(/\s*(?:\uE000\s*)+([.!?]+)(?=\s|$)/g, "$1")
    .replace(/(?:\uE000\s*)+[,;:]+\s*/g, "")
    .replace(/[,;:]\s*(?:\uE000\s*)+$/g, "")
    .replace(/\uE000/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return out;
}
