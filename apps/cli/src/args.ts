import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { isDateString, zonedTimeToUtc } from "@taskboard/core/browser";
import { CliError, UsageError } from "./errors";
import { addDays, dayKey } from "./format";

export type FlagValue = string | boolean | string[] | undefined;

export type CliOption = {
  readonly type: "string" | "boolean";
  readonly multiple?: boolean;
  readonly short?: string;
};

export type CliOptions = Record<string, CliOption>;

export const commonOptions = {
  json: { type: "boolean" },
  url: { type: "string" },
  token: { type: "string" },
  workspace: { type: "string", short: "w" },
  help: { type: "boolean", short: "h" },
} as const satisfies CliOptions;

export type CommonFlags = {
  json?: boolean;
  url?: string;
  token?: string;
  workspace?: string;
  help?: boolean;
};

export type ParsedCli = {
  values: Record<string, FlagValue>;
  positionals: string[];
};

export function parseCli(args: string[], options: CliOptions): ParsedCli {
  try {
    const parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
    return {
      values: parsed.values as Record<string, FlagValue>,
      positionals: parsed.positionals,
    };
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : "Invalid arguments");
  }
}

export function flagString(values: Record<string, FlagValue>, name: string): string | undefined {
  const value = values[name];
  return typeof value === "string" ? value : undefined;
}

export function flagBool(values: Record<string, FlagValue>, name: string): boolean {
  return values[name] === true;
}

export function flagList(values: Record<string, FlagValue>, name: string): string[] {
  const value = values[name];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") return [value];
  return [];
}

export type PropFlag = { name: string; value: string };

/** Parses repeatable `--prop "Name=value"` flags; the first "=" splits name from value. */
export function parsePropFlags(values: Record<string, FlagValue>): PropFlag[] {
  return flagList(values, "prop").map((raw) => {
    const at = raw.indexOf("=");
    if (at <= 0) throw new UsageError(`Invalid --prop "${raw}": use "Name=value"`);
    const name = raw.slice(0, at).trim();
    if (!name) throw new UsageError(`Invalid --prop "${raw}": property name is required`);
    return { name, value: raw.slice(at + 1) };
  });
}

export function commonFlags(values: Record<string, FlagValue>): CommonFlags {
  return {
    json: flagBool(values, "json"),
    url: flagString(values, "url"),
    token: flagString(values, "token"),
    workspace: flagString(values, "workspace"),
    help: flagBool(values, "help"),
  };
}

export function printHelp(text: string): void {
  process.stdout.write(`${text.trimEnd()}\n`);
}

export type DueInput =
  | { kind: "none" }
  | { kind: "date"; value: string }
  | { kind: "datetime"; value: string }
  | { kind: "word"; word: "today" | "tomorrow"; time?: string }
  | { kind: "weekday"; weekday: number; time?: string }
  | { kind: "monthDay"; month: number; day: number; time?: string }
  | { kind: "time"; time: string };

const WEEKDAY_WORDS: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const MONTH_WORDS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Parses "17:30", "5pm", "5:30pm" (and spaced variants) as a 24-hour "HH:mm". */
function parseClockText(text: string): string | null {
  const value = text.trim().toLowerCase();
  const twelve = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/.exec(value);
  if (twelve) {
    const hour = Number(twelve[1]);
    const minute = twelve[2] === undefined ? 0 : Number(twelve[2]);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    const h = (hour % 12) + (twelve[3] === "pm" ? 12 : 0);
    return `${pad(h)}:${pad(minute)}`;
  }
  const clock = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!clock) return null;
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

type DatePhrase =
  | { kind: "date"; value: string }
  | { kind: "word"; word: "today" | "tomorrow" }
  | { kind: "weekday"; weekday: number }
  | { kind: "monthDay"; month: number; day: number };

function invalidDate(raw: string): UsageError {
  return new UsageError(`Invalid --due date "${raw}"`);
}

function isSupportedDate(value: string): boolean {
  return Number(value.slice(0, 4)) >= 1000 && isDateString(value);
}

function parseMonthDay(
  monthWord: string,
  dayText: string,
  yearText: string | undefined,
  raw: string,
): DatePhrase {
  const month = MONTH_WORDS[monthWord.toLowerCase().replace(/\.$/, "")];
  const day = Number(dayText);
  if (!month || !Number.isInteger(day) || day < 1 || day > 31) throw invalidDate(raw);
  if (yearText) {
    const value = `${yearText}-${pad(month)}-${pad(day)}`;
    if (!isSupportedDate(value)) throw invalidDate(raw);
    return { kind: "date", value };
  }
  if (!isDateString(`2024-${pad(month)}-${pad(day)}`)) throw invalidDate(raw);
  return { kind: "monthDay", month, day };
}

function parseDatePhrase(text: string, raw: string): DatePhrase {
  let phrase = text.trim().replace(/\s+/g, " ");
  let next = false;
  if (/^next\s+/i.test(phrase)) {
    next = true;
    phrase = phrase.replace(/^next\s+/i, "");
  } else if (/^on\s+/i.test(phrase)) {
    phrase = phrase.replace(/^on\s+/i, "");
  }
  const lower = phrase.toLowerCase();
  if (lower in WEEKDAY_WORDS) return { kind: "weekday", weekday: WEEKDAY_WORDS[lower] ?? 0 };
  if (next) throw invalidDate(raw);
  if (lower === "today") return { kind: "word", word: "today" };
  if (lower === "tomorrow") return { kind: "word", word: "tomorrow" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(phrase)) {
    if (!isSupportedDate(phrase)) throw invalidDate(raw);
    return { kind: "date", value: phrase };
  }
  const monthFirst = /^([a-z]+\.?) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/i.exec(phrase);
  if (monthFirst?.[1] && monthFirst[2]) {
    return parseMonthDay(monthFirst[1], monthFirst[2], monthFirst[3], raw);
  }
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+\.?)(?: (\d{4}))?$/i.exec(phrase);
  if (dayFirst?.[1] && dayFirst[2]) {
    return parseMonthDay(dayFirst[2], dayFirst[1], dayFirst[3], raw);
  }
  throw new UsageError(
    `Invalid --due "${raw}": use today, tomorrow, fri, friday, "Dec 28", 2026-12-22 or a time like 17:30`,
  );
}

function splitDueTime(text: string): { dateText: string; time?: string } {
  const wholeTime = parseClockText(text);
  if (wholeTime) return { dateText: "", time: wholeTime };
  const parts = text.trim().split(/\s+/);
  for (let i = parts.length - 1; i >= 1; i--) {
    const time = parseClockText(parts.slice(i).join(" "));
    if (!time) continue;
    let dateText = parts.slice(0, i).join(" ").trim();
    dateText = dateText.replace(/\s+at$/i, "").trim();
    return { dateText, time };
  }
  return { dateText: text };
}

export function parseDueInput(raw: string, opts: { allowNone?: boolean } = {}): DueInput {
  const value = raw.trim();
  const lower = value.toLowerCase();
  if (opts.allowNone && lower === "none") return { kind: "none" };
  const isoDateTime = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(value);
  if (isoDateTime?.[1] && isoDateTime[2]) {
    if (!isSupportedDate(isoDateTime[1]) || !parseClockText(isoDateTime[2])) {
      throw invalidDate(raw);
    }
    return { kind: "datetime", value: `${isoDateTime[1]}T${isoDateTime[2]}` };
  }
  const { dateText, time } = splitDueTime(value);
  if (!dateText) {
    if (!time) throw new UsageError('Invalid --due "": use today, tomorrow, fri, "Dec 28" or 17:30');
    return { kind: "time", time };
  }
  const parsed = parseDatePhrase(dateText, raw);
  if (parsed.kind === "date") {
    if (!time) return parsed;
    return { kind: "datetime", value: `${parsed.value}T${time}` };
  }
  return time ? { ...parsed, time } : parsed;
}

/** True when the due input needs your owner's time zone and clock to resolve. */
export function dueNeedsTimezone(due: DueInput): boolean {
  return due.kind === "word" || due.kind === "weekday" || due.kind === "monthDay" || due.kind === "time";
}

function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

function nextMonthDay(today: string, month: number, day: number): string {
  const startYear = Number(today.slice(0, 4));
  for (let year = startYear; year <= startYear + 8; year++) {
    const candidate = `${year}-${pad(month)}-${pad(day)}`;
    if (isDateString(candidate) && candidate >= today) return candidate;
  }
  return today;
}

/** The due value to send to the API; relative days use your owner's time zone. */
export function dueValue(due: DueInput, tz: string, now: Date): string | null {
  if (due.kind === "none") return null;
  if (due.kind === "date" || due.kind === "datetime") return due.value;
  const today = dayKey(now, tz);
  switch (due.kind) {
    case "word": {
      const day = due.word === "today" ? today : addDays(today, 1);
      return due.time ? zonedTimeToUtc(day, due.time, tz).toISOString() : day;
    }
    case "weekday": {
      const delta = (due.weekday - weekdayOf(today) + 7) % 7 || 7;
      const day = addDays(today, delta);
      return due.time ? zonedTimeToUtc(day, due.time, tz).toISOString() : day;
    }
    case "monthDay": {
      const day = nextMonthDay(today, due.month, due.day);
      return due.time ? zonedTimeToUtc(day, due.time, tz).toISOString() : day;
    }
    case "time": {
      const at = zonedTimeToUtc(today, due.time, tz);
      const day = at.getTime() <= now.getTime() ? addDays(today, 1) : today;
      return zonedTimeToUtc(day, due.time, tz).toISOString();
    }
  }
}

export type NotesInput = { kind: "text"; value: string } | { kind: "file"; path: string } | { kind: "stdin" };

export function parseNotesInput(values: Record<string, FlagValue>): NotesInput | undefined {
  const notes = flagString(values, "notes");
  const notesFile = flagString(values, "notes-file");
  if (notes !== undefined && notesFile !== undefined) {
    throw new UsageError("Use either --notes or --notes-file, not both");
  }
  if (notes === "-") return { kind: "stdin" };
  if (notes !== undefined) return { kind: "text", value: notes };
  if (notesFile !== undefined) return { kind: "file", path: notesFile };
  return undefined;
}

export async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function resolveNotes(input: NotesInput | undefined): Promise<string | undefined> {
  if (!input) return undefined;
  if (input.kind === "text") return input.value;
  if (input.kind === "stdin") return readStdinText();
  try {
    return await readFile(input.path, "utf8");
  } catch (err) {
    throw new CliError(
      `Could not read notes file "${input.path}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
