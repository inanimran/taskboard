/**
 * Quick add: pulls the priority, labels, board and date out of a one-line task title ("Pay rent !high
 * #bills +HOME tomorrow 5pm"). Everything else stays as typed. Dates, times and repeats count only at the
 * end of a title, see `datesAtEnd`; fields that ask for a date read them anywhere. Pure and synchronous, so
 * it can run on every keystroke. A backslash before a token keeps it literal ("\!high").
 */
import { addDays, dayKey, isDateString, parseRecurrence, zonedTimeToUtc } from "@taskboard/core/browser";
import { nextWeekDay, safeTimezone } from "./date";

export type QuickAddPriority = "low" | "normal" | "high";
export type QuickAddTokenKind = "date" | "time" | "priority" | "label" | "board" | "recurrence" | "assignee";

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
export type QuickAddUser = { id: string; username: string };

export type QuickAddOptions = {
  tz: string;
  /**
   * Also reads dates, times and repeats: `end` where a title ends with them, as in "Pay rent tomorrow 5pm",
   * and `true` anywhere, together with p1 to p3, for fields that ask for a date.
   */
  dates?: boolean | "end";
  /** Dates at the end that the person turned back into plain words. */
  plainDates?: readonly PlainDate[];
  /** The day that a time or a repeat without a date of its own goes with, instead of today. */
  defaultDay?: string;
  now?: Date;
  boards?: QuickAddBoard[];
  /** Boards that take no tasks. A `+BOARD` that only names one of these is reported, not applied. */
  archivedBoards?: QuickAddBoard[];
  /** Labels of any boards; only those of the target board are matched. */
  labels?: QuickAddLabel[];
  /** Board used when the text names none. */
  defaultBoardId?: string;
  /** Fixes the board: a `+BOARD` token is still removed from the title but not applied. */
  lockedBoardId?: string;
  /** Enabled people; `@name` only parses when more than one account exists. */
  users?: QuickAddUser[];
  /** Overrides the account count: true when more than one account exists, even if only you are enabled. */
  multiUser?: boolean;
  currentUserId?: string;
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
  assigneeId?: string;
  /** "you" for the signed-in person, else the username. */
  assigneeName?: string;
  /** A `+BOARD` token was typed where the board is locked. */
  boardIgnored: boolean;
  /** The archived board that a `+BOARD` token names. */
  archivedBoard?: QuickAddBoard;
  recurrence?: string;
  tokens: QuickAddToken[];
  unknownLabels: UnknownLabel[];
};

type Ctx = { today: string; tz: string; now: Date; defaultDay: string | undefined };
type Hit = {
  kind: QuickAddTokenKind;
  length: number;
  value: string;
  /** More often just a word, so it counts only beside a time or a day of a month. */
  isWord?: boolean;
};
type Matcher = (rest: string, ctx: Ctx) => Hit | null;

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
const WEEKDAY_RECURRENCE_TEXT = new RegExp(`\\bevery\\s+(${WEEKDAY_RECURRENCE_ALT})${END}`, "i");
const TIME_SOURCE = "(?:at )?(?:\\d{1,2}(?::\\d{2})? ?(?:am|pm)|\\d{1,2}:\\d{2}|\\d{4})";
const LIST_AFTER_WEEKDAY = new RegExp(
  `^(?:\\s+${TIME_SOURCE})?\\s*(?:,|\\band\\b|\\bor\\b)\\s*(?:${WEEKDAY_RECURRENCE_ALT})${END}`,
  "i",
);
const isWeeks = (unit: string | undefined) => Boolean(unit?.toLowerCase().startsWith("week"));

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
  rule("date", "today", (_m, c) => c.today),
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

const TIME_RULES: Matcher[] = [
  // "friday 2027" is a year.
  rule("time", TIME_SOURCE, (m) => (/^(?:19|20)\d{2}$/.test(m[0]) ? null : parseTimeText(m[0]))),
];

const ANY_PRIORITY = rule("priority", alt(PRIORITIES), (m) => PRIORITIES[m[0].toLowerCase()] ?? null);

const REPEAT_RULES: Matcher[] = [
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

type Probe = (rest: string, start: number, escaped: boolean) => Hit | null;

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
    if (text[i] === "\\") {
      const escaped = probe(text.slice(i + 1), i + 1, true);
      if (escaped) {
        escapes.push(i);
        skipUntil = i + 1 + escaped.length;
      }
      continue;
    }
    const hit = probe(text.slice(i), i, false);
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
const DUE_RULES = [...DATE_RULES, ...TIME_RULES, ...REPEAT_RULES];
/** In a field that asks for a date, "sat 7pm" is one. */
const DAY_BEFORE_TIME = rule("date", `(${AMBIGUOUS_WEEKDAYS})(?=,?\\s+${TIME_SOURCE}${END})`, (m, c) =>
  nextWeekday(m[1] ?? "", c.today),
);
const RULES = [DAY_BEFORE_TIME, ...DUE_RULES, ANY_PRIORITY];
const PRIORITY_MARK = rule(
  "priority",
  "!(?:high|h|normal|n|low|l)",
  (m) => PRIORITIES[m[0].toLowerCase()] ?? null,
);

/** Days that count in a title only beside a time. "SAT" in capitals is something else. */
const WORD_RULES = [
  rule("date", AMBIGUOUS_WEEKDAYS, (m, c) => (/^.[A-Z]/.test(m[0]) ? null : nextWeekday(m[0], c.today))),
  rule("date", "tonight|this (?:morning|afternoon|evening)", (_m, c) => c.today),
].map(
  (matcher): Matcher =>
    (rest, ctx) => {
      const hit = matcher(rest, ctx);
      return hit && { ...hit, isWord: true };
    },
);
const TITLE_RULES = [...WORD_RULES, ...DUE_RULES, PRIORITY_MARK];

type PlacedHit = Hit & { start: number };

const isDue = ({ kind }: Pick<Hit, "kind">) => kind === "date" || kind === "time" || kind === "recurrence";

const words = (text: string) => new Set(text.split(" "));
/** After one of these, a date is part of what the title says: "Prepare for Monday", "Notes from today". */
const LINKS = words(
  "a about after an and are around as at before between but concerning during for from if in into " +
    "is like nor not of off or our over past per re regarding since some than that the their through " +
    "till to until vs was were what when which while with without your my his her its this",
);
/** When only one of these is left, the date is what it is about: "Plan next week", "Skip friday". */
const VERBS = words(
  "block book cancel celebrate clear discuss enjoy finish move organise organize plan prep prepare recap " +
    "reschedule review schedule seize skip start summarise summarize",
);
/** What starts with one of these asks something, and the date is part of it: "What to do today". */
const QUESTIONS = words("are did does how is was were what when where which who why");
/** Days with a name of their own: "Black Friday", "Easter Monday". */
const NAMED_DAYS = words(
  "ash black blue casual cyber easter fat freaky giving girl good holy maundy palm shrove super taco tgi",
);
/** Longer waits are mostly what a title is about: "Around the world in 80 days". */
const LONGEST_DAYS = 14;
const LONGEST_WEEKS = 8;

function isLongWait(text: string): boolean {
  const [, count, unit] = /^in (\d+) (day|week)/i.exec(text) ?? [];
  return Number(count) > (unit?.toLowerCase() === "week" ? LONGEST_WEEKS : LONGEST_DAYS);
}

/** Words that name a day, whatever else stands around them. */
const DAY_WORD = new RegExp(
  `^(?:(?:${WEEKDAY_ALT}|sunday|saturday)s?|today|tonight|tomorrow|tmrw|tmr|yesterday)$`,
  "i",
);
/** Words of the calendar and the clock that this does not read by themselves. */
const WHEN_WORD = new RegExp(
  `^(?:sun|sat|${MONTH_ALT}|(?:weekend|weekday|day|week|month|year)s?|(?:morning|afternoon|evening|night)s|` +
    "noon|midday|midnight|lunchtime|dinnertime|eod|cob|eve|christmas|xmas|easter|halloween|thanksgiving|daily|" +
    "weekly|monthly|yearly|nightly|hourly|fortnightly|quarterly|annually|biweekly|bimonthly|midweek|" +
    "weeknights?|fortnights?|holidays?|[ap]\\.?m|o'?clock|hours?|hrs?|minutes?|mins?|early|late|mid|end|" +
    "once|twice|times)$",
  "i",
);
/** Numbers and order in words. */
const COUNT_WORD = new RegExp(
  "^(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|" +
    "thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|half|" +
    "quarter|couple|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|" +
    "tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|" +
    "twentieth|thirtieth|last|next|previous|following|" +
    "coming|other|every|each|all|whole)(?:-?ish)?$",
  "i",
);
/** Says when wherever it stands: "in june", "next month", "on the 15th", "in two weeks". */
const WHEN_PHRASE = new RegExp(
  `(?:^|\\s)(?:in|on|next|this|last)\\s+(?:the\\s+)?(?:${MONTH_ALT}|sun|sat|\\d{1,2}(?:st|nd|rd|th)|` +
    "(?:[\\p{L}\\d]+\\s+)?(?:weekend|day|week|month|quarter|year)s?)(?![\\p{L}\\d])",
  "iu",
);
/** What can be an hour or a day of a month: "7", "7ish", "9.30", "2nd", "7-9", "24/12". Not "1.5" or "2041". */
const CLOCK_NUMBER = new RegExp(
  "^(?:(?:[0-2]?\\d|3[01])(?:[:.h]\\d{2})?-?(?:ish|h|hrs?|[ap]m?|st|nd|rd|th|[½¼¾])?|" +
    "\\d{1,2}(?:[.:]\\d{2})?(?:[-–—/]\\d{1,2}(?:[.:]\\d{2})?)+(?:am|pm)?(?:[-/]\\d{2,4})?|" +
    "\\d{1,2}\\.\\d{1,2}\\.(?:\\d{2,4})?|\\d{4}-\\d{1,2}(?:-\\d{1,2})?)$",
  "i",
);

/** The parts of a day, with the first and the last hour that go with each. */
const DAY_PARTS: Record<string, [first: number, last: number]> = {
  morning: [4, 11],
  afternoon: [12, 18],
  evening: [16, 23],
  night: [18, 23],
};
const DAY_PART = /(morning|afternoon|evening|night)$/i;

/** "mon-fri" and "mon/wed" are two words here, as are the comma and the dot at the end of one. */
const wordsIn = (text: string) =>
  text
    .split(/\s+/)
    .flatMap((word) => [word, ...word.split(/[-–—/&+,]/)])
    .map((word) => word.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, ""))
    .filter(Boolean);

/**
 * Whether a word can be a part of when: a day, a time, a number that can be an hour or a day of a month, or an
 * order such as "second". Right before a date it may belong to it, and then reading only the rest would be
 * wrong: "Call at 7 tomorrow", "Lunch next month 1pm".
 */
function isPartOfWhen(word: string): boolean {
  return (
    CLOCK_NUMBER.test(word.replace(/[,;)]+$/, "")) ||
    wordsIn(word).some((part) => DAY_WORD.test(part) || WHEN_WORD.test(part) || COUNT_WORD.test(part))
  );
}

/** `text` without what the person turned into plain words, by hand or with a backslash. */
const withoutPlain = (text: string, plain: readonly PlainDate[]) =>
  plain
    .reduce((rest, { start, end }) => rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end), text)
    .replace(/(?:^|\s)\\\S+/g, " ");

/** Whether the words before a date or time leave it alone, so that it stands for all that is said about when. */
function isWhole(before: string, found: readonly PlacedHit[], plain: readonly PlainDate[]): boolean {
  const [last = "", earlier = ""] = before.trimEnd().split(/\s+/).reverse();
  const hasDay = found.some(({ kind }) => kind !== "time");
  // The person said that it is just a word. A time still needs the day it names.
  if (hasDay && (plain.some(({ end }) => end === before.length) || last.startsWith("\\"))) return true;
  if (isPartOfWhen(last)) return false;
  // "Movie night friday" names an evening out, "tomorrow in the evening 6pm" a time.
  if (DAY_PART.test(last)) return /^night$/i.test(last) && (hasDay || !LINKS.has(earlier.toLowerCase()));
  // Further back as well: "Lunch next month with Sam 1pm", "Trip in june with Sam friday".
  const rest = hasDay ? withoutPlain(before, plain) : before;
  if (WHEN_PHRASE.test(rest) || wordsIn(rest).some((word) => DAY_WORD.test(word))) return false;
  return hasDay || !WHEN_WORD.test(earlier);
}

/** Where a date stands that the person turned back into plain words of the title. */
export type PlainDate = { start: number; end: number };

/**
 * The plain dates of `text` in `next`, the same text after an edit. One whose words changed is no longer
 * among them, so it is read anew.
 */
export function movePlain(text: string, next: string, plain: readonly PlainDate[]): PlainDate[] {
  const shorter = Math.min(text.length, next.length);
  let same = 0;
  while (same < shorter && text[same] === next[same]) same += 1;
  let sameEnd = 0;
  while (sameEnd < shorter - same && text.at(-1 - sameEnd) === next.at(-1 - sameEnd)) sameEnd += 1;
  const moved = next.length - text.length;
  return plain.flatMap(({ start, end }) => {
    const by = end <= same ? 0 : start >= text.length - sameEnd ? moved : null;
    if (by === null) return [];
    const isWord = start + by === 0 || /\s/.test(next[start + by - 1] ?? "");
    return isWord && AT_END.test(next.slice(end + by)) ? [{ start: start + by, end: end + by }] : [];
  });
}

/**
 * Whether digits that look like a time can as well be something else: "3:16" without a day beside it, and
 * "1530" without one right before it.
 */
function isLooseTime(
  text: string,
  { kind, start, length }: PlacedHit,
  hits: readonly PlacedHit[],
  after: readonly PlacedHit[],
): boolean {
  if (kind !== "time") return false;
  const typed = text.slice(start, start + length);
  if (!/^(?:\d:\d{2}|\d{4})$/.test(typed)) return false;
  return !hitBefore(text, start, hits.filter(isDue)) && (after.length === 0 || !typed.includes(":"));
}

/** The hit that ends right before `start`, with at most a comma in between. */
function hitBefore(text: string, start: number, hits: readonly PlacedHit[]): PlacedHit | undefined {
  const end = text.slice(0, start).replace(/\s*,?\s*$/, "").length;
  return hits.find((hit) => hit.start + hit.length === end);
}

/** What of `text` was read as its date, time and repeat. What stands together is one phrase. */
export function duePhrases(text: string, { tokens }: Pick<QuickAddResult, "tokens">): PlainDate[] {
  const phrases: PlainDate[] = [];
  for (const { start, end } of tokens.filter(isDue)) {
    const last = phrases.at(-1);
    if (last && /^[\s,]*$/.test(text.slice(last.end, start))) last.end = end;
    else phrases.push({ start, end });
  }
  return phrases;
}

const WEEKDAY_ONLY = new RegExp(`^(?:on )?(${alt(WEEKDAYS)})$`, "i");

/** "sat 2 jan" is one date when that is a Saturday; null when the two do not go together. */
function withWeekday(text: string, weekday: PlacedHit, date: PlacedHit): PlacedHit | null {
  const name = WEEKDAY_ONLY.exec(text.slice(weekday.start, weekday.start + weekday.length))?.[1];
  if (!name || !/\d/.test(text.slice(date.start, date.start + date.length))) return null;
  if (weekdayOf(date.value) !== WEEKDAYS[name.toLowerCase()]) return null;
  return { ...date, start: weekday.start, length: date.start + date.length - weekday.start };
}

/**
 * The date, time and repeat a title ends with, of all that look like one. A title may hold such words
 * anywhere, so it is careful: only the very end counts, where labels and the like may stand among them, and
 * not when the words before need them. It reads all that is said about when, or nothing: a day that is left
 * out would make a wrong date of the rest.
 */
function datesAtEnd(
  text: string,
  hits: readonly PlacedHit[],
  plain: readonly PlainDate[],
  today: string,
): PlacedHit[] {
  const found: PlacedHit[] = [];
  // "Pay rent tomorrow!" as well, but "Pay rent tomorrow?" asks.
  let position = text.replace(/(?<=[\p{L}\d])(?:!{1,3}|\.)\s*$/u, "").length;
  let before = "";
  /** Where a part of the day ends whose day comes next: "monday morning". */
  let partEnd: number | null = null;
  for (;;) {
    const rest = text.slice(0, position).replace(/\s+$/, "");
    const comma = found.length > 0 ? /\s*,$/.exec(rest) : null;
    const end = rest.length - (comma?.[0].length ?? 0);
    if (end <= 0) break;
    const hit = hits.find((item) => item.start + item.length === end);
    if (hit && !isDue(hit)) {
      position = hit.start;
      continue;
    }
    const isWord =
      !hit ||
      plain.some(({ start, end: plainEnd }) => start <= hit.start && end <= plainEnd) ||
      isLooseTime(text, hit, hits, found) ||
      (hit.isWord && !hasPartner(text, hit, hits, found));
    if (isWord) {
      const word = /\S+$/.exec(text.slice(0, end))?.[0] ?? "";
      // A label that does not exist yet, or a mark that is still being typed.
      if (!hit && /^[#+!@]/.test(word) && (word.length > 1 || found.length === 0)) {
        position = end - word.length;
        continue;
      }
      const start = end - word.length;
      if (!hit && partEnd === null && word.toLowerCase() in DAY_PARTS) {
        const day = hits.find(
          (item) => isDue(item) && item.kind !== "time" && item.start + item.length === start - 1,
        );
        if (day) {
          partEnd = end;
          position = start;
          continue;
        }
      }
      before = text.slice(0, end);
      break;
    }
    const day = found.find(({ kind }) => kind === hit.kind);
    if (day) {
      const whole = hit.kind === "date" && day === found[0] ? withWeekday(text, hit, day) : null;
      if (!whole) return [];
      found[0] = whole;
      position = whole.start;
      continue;
    }
    if (isLongWait(text.slice(hit.start, end))) return [];
    // "due by friday" as a whole says when.
    const lead = /(?:^|\s)((?:due(?: by| on)?|by) )$/i.exec(text.slice(0, hit.start))?.[1]?.length ?? 0;
    const start = hit.start - lead;
    found.unshift({ ...hit, start, length: (partEnd ?? end) - start });
    partEnd = null;
    position = start;
  }
  const first = found[0];
  if (!first || !before || partEnd !== null) return [];
  if (!isWhole(before, found, plain) || !isPartKept(text, found)) return [];

  const written = text.slice(first.start, first.start + first.length);
  const last = (/\S+$/.exec(before)?.[0] ?? "").toLowerCase();
  // A day that is over is the name of something: "Update RFC 2026-01-10".
  if (found.some(({ kind, value }) => kind === "date" && value < today)) return [];
  if (found.some((hit) => hit.kind === "date" && isJustOver(text, hit, today))) return [];
  // Also behind a colon or a dash: "Write a post: What changed today".
  const clauses = [before, before.split(/[:;.!?]\s+|\s[–—-]\s+/).at(-1) ?? ""];
  if (clauses.some((clause) => QUESTIONS.has(/^\s*(\S+)/.exec(clause)?.[1]?.toLowerCase() ?? ""))) return [];
  if (LINKS.has(last) || /[:;&/+@#!–—-]$/.test(last)) return [];
  const isOnlyWord = !/\s/.test(before.trim());
  if (isOnlyWord && VERBS.has(last)) return [];
  if (first.kind === "date" && /^(?:sun|mon|tue|wed|thu|fri|sat)/i.test(written) && NAMED_DAYS.has(last))
    return [];
  // "Read USA Today", but not "Call Today".
  if (/^(?:The )?Day After/.test(written)) return [];
  if (/^To(?:day|morrow)/.test(written) && !isOnlyWord && /^\p{Lu}/u.test(before.slice(-last.length)))
    return [];

  return found;
}

/** "dec 29" a day later is hardly the one in a year. */
const JUST_OVER_DAYS = 60;

function isJustOver(text: string, { start, length, value }: PlacedHit, today: string): boolean {
  if (/\d{4}/.test(text.slice(start, start + length))) return false;
  const before = `${Number(value.slice(0, 4)) - 1}${value.slice(4)}`;
  return before < today && before >= addDays(today, -JUST_OVER_DAYS);
}

/** Whether "sat", "sun" or "tonight" stands beside a time or a day of a month, which makes it a date. */
function hasPartner(
  text: string,
  hit: PlacedHit,
  hits: readonly PlacedHit[],
  after: readonly PlacedHit[],
): boolean {
  if (after.some(({ kind }) => kind === "time" || kind === "date")) return true;
  const time = hitBefore(text, hit.start, hits);
  return time?.kind === "time" && !isLooseTime(text, time, hits, [hit]);
}

/**
 * Whether a part of the day has a time that goes with it. Only a time can keep "tomorrow evening", and
 * "monday evening 6:30" is not 6:30 in the morning.
 */
function isPartKept(text: string, found: readonly PlacedHit[]): boolean {
  const day = found.find(({ kind }) => kind !== "time");
  const part = day && DAY_PART.exec(text.slice(day.start, day.start + day.length))?.[1]?.toLowerCase();
  if (!part) return true;
  const time = found.find(({ kind }) => kind === "time");
  const [first, last] = DAY_PARTS[part] ?? [0, 0];
  const hour = Number(time?.value.slice(0, 2));
  return time !== undefined && first <= hour && hour <= last;
}

export function parseQuickAdd(text: string, options: QuickAddOptions): QuickAddResult {
  const tz = safeTimezone(options.tz);
  const now = options.now ?? new Date();
  const ctx: Ctx = { today: dayKey(now, tz), tz, now, defaultDay: options.defaultDay };
  const rules = options.dates === true ? RULES : options.dates ? TITLE_RULES : [PRIORITY_MARK];
  const boards = options.boards ?? [];
  const archivedBoards = options.lockedBoardId ? [] : (options.archivedBoards ?? []);
  const findBoard = (rest: string) => boardHit(rest, boards) ?? boardHit(rest, archivedBoards);

  // Pass 1: the board decides which labels can match.
  const firstBoard = scan(text, (rest) => {
    const hit = findBoard(rest);
    return hit ? { kind: "board", length: hit.length, value: hit.item.id } : null;
  }).hits[0];
  const typedBoard = boards.find((b) => b.id === firstBoard?.value);
  const boardIgnored = Boolean(typedBoard && options.lockedBoardId);
  const targetBoardId = options.lockedBoardId ?? typedBoard?.id ?? options.defaultBoardId;
  const labels = (options.labels ?? []).filter((l) => !targetBoardId || l.boardId === targetBoardId);
  const users = options.users ?? [];
  const member = options.multiUser ?? users.length > 1;
  // A trailing dot, comma and the like end an @name only before whitespace or the end of the text, so
  // "@bob.jones" stays text unless that is someone's full name.
  const assigneeEnd = /^(?:$|\s|[,.;:!?)]+(?=$|\s))/;
  const assigneeHit = (rest: string) => {
    if (!member) return null;
    if (options.currentUserId && rest.toLowerCase().startsWith("@me")) {
      const length = 3;
      if (assigneeEnd.test(rest.slice(length))) return { id: options.currentUserId, length };
    }
    if (!rest.startsWith("@")) return null;
    const lower = rest.toLowerCase();
    let best: { id: string; length: number } | null = null;
    for (const user of users) {
      if (!user.username) continue;
      const length = 1 + user.username.length;
      if (best && best.length >= length) continue;
      if (lower.startsWith(user.username.toLowerCase(), 1) && assigneeEnd.test(rest.slice(length))) {
        best = { id: user.id, length };
      }
    }
    return best;
  };

  // Pass 2: every family. Labels repeat; the first date, time, priority, board and recurrence win.
  const taken = new Set<QuickAddTokenKind>();
  const unknownLabels: UnknownLabel[] = [];
  const accept = (hit: Hit, escaped: boolean): Hit | null => {
    if (escaped || hit.kind === "label") return hit;
    // Which of them count is decided once all are known.
    if (options.dates === "end" && isDue(hit)) return hit;
    if (taken.has(hit.kind)) return null;
    taken.add(hit.kind);
    return hit;
  };
  const { hits: allHits, escapes } = scan(text, (rest, start, escaped) => {
    const label = namedHit(rest, "#", labels, (l) => [l.name]);
    if (label) return accept({ kind: "label", length: label.length, value: label.item.id }, escaped);
    const board = findBoard(rest);
    if (board) return accept({ kind: "board", length: board.length, value: board.item.id }, escaped);
    const assignee = assigneeHit(rest);
    if (assignee) {
      return accept({ kind: "assignee", length: assignee.length, value: assignee.id }, escaped);
    }
    const unknown = UNKNOWN_LABEL.exec(rest);
    if (unknown?.[1]) {
      if (!escaped) unknownLabels.push({ name: unknown[1], start, end: start + unknown[0].length });
      return null;
    }
    const isFirstWord = text.slice(0, start).trim() === "";
    for (const matcher of rules) {
      const hit = matcher(rest, ctx);
      // "P1 outage" is a title about a P1.
      if (isFirstWord && hit?.kind === "priority" && !rest.startsWith("!")) continue;
      const accepted = hit && accept(hit, escaped);
      if (accepted) return accepted;
    }
    return null;
  });

  const atEnd =
    options.dates === "end" ? datesAtEnd(text, allHits, options.plainDates ?? [], ctx.today) : null;
  const hits = atEnd
    ? [...allHits.filter((hit) => !isDue(hit)), ...atEnd].sort((a, b) => a.start - b.start)
    : allHits;

  const tokens: QuickAddToken[] = hits.map((h) => ({
    kind: h.kind,
    text: text.slice(h.start, h.start + h.length),
    start: h.start,
    end: h.start + h.length,
    value: h.value,
  }));
  const tokenValue = (kind: QuickAddTokenKind) => tokens.find((t) => t.kind === kind)?.value;
  const assigneeId = tokenValue("assignee");
  const assigneeName = assigneeId
    ? assigneeId === options.currentUserId
      ? "you"
      : users.find((user) => user.id === assigneeId)?.username
    : undefined;
  const labelIds = [...new Set(tokens.filter((t) => t.kind === "label").map((t) => t.value))];
  const recurrence = tokenValue("recurrence");
  const recurrenceText = tokens.find((t) => t.kind === "recurrence")?.text;
  const weekdayMatch = recurrenceText ? WEEKDAY_RECURRENCE_TEXT.exec(recurrenceText) : null;
  // On the default day itself, if it is that weekday.
  const from = ctx.defaultDay ? addDays(ctx.defaultDay, -1) : ctx.today;
  const recurrenceDate = weekdayMatch ? nextWeekday(weekdayMatch[1] ?? "", from) : undefined;

  return {
    title: buildTitle(text, tokens, escapes, atEnd ?? []),
    due: resolveDue(tokenValue("date"), tokenValue("time"), recurrence, ctx, recurrenceDate),
    priority: tokenValue("priority") as QuickAddPriority | undefined,
    labelNames: labelIds.map((id) => labels.find((l) => l.id === id)?.name ?? ""),
    labelIds,
    boardKey: boardIgnored ? undefined : typedBoard?.key,
    boardId: boardIgnored ? undefined : typedBoard?.id,
    assigneeId,
    assigneeName,
    boardIgnored,
    archivedBoard: archivedBoards.find((b) => b.id === firstBoard?.value),
    recurrence,
    tokens,
    unknownLabels,
  };
}

/** A time alone means today, or tomorrow once it has passed; a recurrence alone starts on its day or today. */
function resolveDue(
  date: string | undefined,
  time: string | undefined,
  recurrence: string | undefined,
  { today, tz, now, defaultDay }: Ctx,
  recurrenceDate: string | undefined,
): string | undefined {
  /** What repeats on weekdays does not start on a weekend. */
  const start = (day: string) => {
    if (recurrence !== "weekdays") return day;
    const weekday = weekdayOf(day);
    return addDays(day, weekday === 6 ? 2 : weekday === 0 ? 1 : 0);
  };
  const day = date ?? recurrenceDate ?? (defaultDay && start(defaultDay));
  if (!time) return date ?? recurrenceDate ?? (recurrence ? (day ?? start(today)) : undefined);
  const at = zonedTimeToUtc(day ?? start(today), time, tz);
  if (!day && at.getTime() <= now.getTime())
    return zonedTimeToUtc(start(addDays(today, 1)), time, tz).toISOString();
  return at.toISOString();
}

/**
 * Cuts tokens (leaving a space) and escape backslashes (leaving nothing), then collapses whitespace. The
 * commas before the dates a title ends with go too.
 */
function buildTitle(
  text: string,
  tokens: QuickAddToken[],
  escapes: number[],
  atEnd: readonly PlacedHit[],
): string {
  const cuts = [
    ...tokens.map((t) => ({ start: t.start, end: t.end, with: " " })),
    ...escapes.map((i) => ({ start: i, end: i + 1, with: "" })),
    ...atEnd.flatMap(({ start }) => {
      const comma = /,\s*$/.exec(text.slice(0, start));
      return comma ? [{ start: comma.index, end: start, with: " " }] : [];
    }),
  ].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const cut of cuts) {
    out += text.slice(cursor, cut.start) + cut.with;
    cursor = cut.end;
  }
  const title = (out + text.slice(cursor)).replace(/\s+/g, " ").trim();
  // "Pay rent tomorrow!" leaves "Pay rent!".
  return atEnd.length > 0 ? title.replace(/ ([.!]+)$/, "$1") : title;
}
