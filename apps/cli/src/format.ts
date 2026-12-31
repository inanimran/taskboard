import {
  addDays,
  clockOf,
  dayKey,
  daysBetweenDays,
  formatClock,
  type TimeFormat,
} from "@taskboard/core/browser";

export { addDays, dayKey };

export type Colors = {
  bold: (text: string) => string;
  dim: (text: string) => string;
  red: (text: string) => string;
  green: (text: string) => string;
  yellow: (text: string) => string;
  blue: (text: string) => string;
  magenta: (text: string) => string;
  cyan: (text: string) => string;
};

const identity = (text: string) => text;
const ansi =
  (code: number) =>
  (text: string): string =>
    `\x1b[${code}m${text}\x1b[0m`;

export function createColors(enabled: boolean): Colors {
  if (!enabled) {
    return {
      bold: identity,
      dim: identity,
      red: identity,
      green: identity,
      yellow: identity,
      blue: identity,
      magenta: identity,
      cyan: identity,
    };
  }
  return {
    bold: ansi(1),
    dim: ansi(2),
    red: ansi(31),
    green: ansi(32),
    yellow: ansi(33),
    blue: ansi(34),
    magenta: ansi(35),
    cyan: ansi(36),
  };
}

/** What a terminal would act on: control characters, and those that change the order of the rest. */
const ACTS = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** Text that somebody else wrote, safe to print; its line breaks stay. */
export function printableText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(ACTS, (sign) => (sign === "\n" || sign === "\t" ? sign : "\ufffd"));
}

/** The same for what belongs on one line, such as a name. */
export function printable(text: string): string {
  return text.replace(ACTS, "\ufffd");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)} ${units[unit]}`;
}

export function visibleLength(text: string): number {
  return Array.from(text).length;
}

function truncate(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  const chars = Array.from(text);
  if (chars.length <= maxWidth) return text;
  if (maxWidth === 1) return "…";
  return `${chars.slice(0, maxWidth - 1).join("")}…`;
}

export type TableOptions = {
  maxWidth?: number;
  flexColumn?: number;
  colorCell?: (row: number, column: number, value: string) => string;
  colorHeader?: (value: string) => string;
};

export function renderTable(headers: string[], rows: string[][], options: TableOptions = {}): string {
  const widths = headers.map((header, column) =>
    Math.max(visibleLength(header), ...rows.map((row) => visibleLength(row[column] ?? "")), 0),
  );
  if (options.maxWidth !== undefined && options.flexColumn !== undefined) {
    const flex = options.flexColumn;
    const flexWidth = widths[flex];
    if (flexWidth !== undefined) {
      const total = widths.reduce((sum, width) => sum + width, 0) + 2 * (headers.length - 1);
      if (total > options.maxWidth) {
        const otherWidths = total - flexWidth;
        widths[flex] = Math.max(1, Math.min(flexWidth, options.maxWidth - otherWidths));
      }
    }
  }
  const formatRow = (cells: string[], rowIndex: number, header: boolean): string =>
    cells
      .map((cell, column) => {
        const width = widths[column] ?? 0;
        const plain = truncate(cell ?? "", width);
        const styled = header
          ? (options.colorHeader?.(plain) ?? plain)
          : (options.colorCell?.(rowIndex, column, plain) ?? plain);
        return `${styled}${" ".repeat(Math.max(0, width - visibleLength(plain)))}`;
      })
      .join("  ")
      .trimEnd();
  const lines = [formatRow(headers, -1, true), ...rows.map((row, index) => formatRow(row, index, false))];
  return lines.join("\n");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function shortDate(day: string, today: string): string {
  if (day.slice(0, 4) !== today.slice(0, 4)) return day;
  const month = MONTHS[Number(day.slice(5, 7)) - 1] ?? day.slice(5, 7);
  return `${month} ${Number(day.slice(8, 10))}`;
}

export type DueTone = "overdue" | "today" | "soon" | "normal" | "none";
export type DueDisplay = { text: string; tone: DueTone };

export function dueDisplay(
  dueAt: string | null,
  now: Date,
  tz: string,
  timeFormat: TimeFormat = "auto",
): DueDisplay {
  if (!dueAt) return { text: "-", tone: "none" };
  const today = dayKey(now, tz);
  if (dueAt.length === 10) {
    const diff = daysBetweenDays(today, dueAt);
    if (diff < 0) return { text: `overdue ${-diff}d`, tone: "overdue" };
    if (diff === 0) return { text: "today", tone: "today" };
    if (diff === 1) return { text: "tomorrow", tone: "soon" };
    if (diff <= 7) return { text: `in ${diff}d`, tone: "soon" };
    return { text: shortDate(dueAt, today), tone: "normal" };
  }
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return { text: dueAt, tone: "normal" };
  const day = dayKey(date, tz);
  const clock = formatClock(clockOf(date.toISOString(), tz) ?? "", timeFormat);
  const diff = daysBetweenDays(today, day);
  if (date.getTime() < now.getTime()) {
    if (diff < 0) return { text: `overdue ${-diff}d`, tone: "overdue" };
    const minutes = Math.max(1, Math.round((now.getTime() - date.getTime()) / 60_000));
    if (minutes < 60) return { text: `overdue ${minutes}m`, tone: "overdue" };
    return { text: `overdue ${Math.round(minutes / 60)}h`, tone: "overdue" };
  }
  if (diff === 0) return { text: `today ${clock}`, tone: "today" };
  if (diff === 1) return { text: `tomorrow ${clock}`, tone: "soon" };
  if (diff > 1 && diff <= 7) return { text: `in ${diff}d ${clock}`, tone: "soon" };
  return { text: `${shortDate(day, today)} ${clock}`, tone: "normal" };
}

export function toneColor(colors: Colors, tone: DueTone): (text: string) => string {
  if (tone === "overdue") return colors.red;
  if (tone === "today") return colors.yellow;
  if (tone === "soon") return colors.cyan;
  return colors.dim;
}

export function formatTimestamp(iso: string, tz: string, timeFormat: TimeFormat = "auto"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const clock = clockOf(iso, tz);
  return `${dayKey(date, tz)} ${clock ? formatClock(clock, timeFormat) : ""}`;
}

/** Actor name for readable output: "token:Claude" prints as "Claude". */
export function displayActor(actor: string | null | undefined): string {
  if (!actor) return "unknown";
  return actor.startsWith("token:") ? actor.slice("token:".length) : actor;
}

export function formatDueAbsolute(dueAt: string, tz: string, timeFormat: TimeFormat = "auto"): string {
  return dueAt.length === 10 ? dueAt : formatTimestamp(dueAt, tz, timeFormat);
}

export function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
