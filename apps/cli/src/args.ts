import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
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
  help: { type: "boolean", short: "h" },
} as const satisfies CliOptions;

export type CommonFlags = {
  json?: boolean;
  url?: string;
  token?: string;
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
  | { kind: "word"; word: "today" | "tomorrow" };

function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

function isClockTime(time: string): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return false;
  return Number(match[1]) <= 23 && Number(match[2]) <= 59;
}

export function parseDueInput(raw: string, opts: { allowNone?: boolean } = {}): DueInput {
  const value = raw.trim();
  const lower = value.toLowerCase();
  if (opts.allowNone && lower === "none") return { kind: "none" };
  if (lower === "today") return { kind: "word", word: "today" };
  if (lower === "tomorrow") return { kind: "word", word: "tomorrow" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (!isRealDay(value)) throw new UsageError(`Invalid --due date "${raw}"`);
    return { kind: "date", value };
  }
  const dateTime = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(value);
  if (dateTime) {
    const day = dateTime[1] ?? "";
    const time = dateTime[2] ?? "";
    if (!isRealDay(day) || !isClockTime(time)) throw new UsageError(`Invalid --due date "${raw}"`);
    return { kind: "datetime", value };
  }
  const choices = opts.allowNone
    ? "YYYY-MM-DD, YYYY-MM-DDTHH:mm, today, tomorrow or none"
    : "YYYY-MM-DD, YYYY-MM-DDTHH:mm, today or tomorrow";
  throw new UsageError(`Invalid --due "${raw}": use ${choices}`);
}

/** The due value to send to the API; relative words use the server's timezone. */
export function dueValue(due: DueInput, tz: string, now: Date): string | null {
  if (due.kind === "none") return null;
  if (due.kind === "date" || due.kind === "datetime") return due.value;
  const today = dayKey(now, tz);
  return due.word === "today" ? today : addDays(today, 1);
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
