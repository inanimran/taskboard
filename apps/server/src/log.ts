import { AsyncLocalStorage } from "node:async_hooks";
import type { LogFormat, LogLevel } from "@taskboard/config";
import { RESERVED_SLUGS } from "@taskboard/platform";
import pino, { type Logger } from "pino";

// Fixed field names: requestId, actor, userId, method, path, status, ms, tool, ok, ip, reason, err,
// component, workspaceId. requestId, actor and workspaceId come from the request context; userId names the target account
// for user and link logs, fromUserId and toUserId the owners when a workspace is handed over. Never log passwords, tokens, cookies, search text, task titles or notes, or a
// workspace's name or address.

type RequestLog = { requestId: string; actor?: string; workspaceId?: string };
type ErrorValue = {
  type: string;
  message: string;
  code?: unknown;
  stack?: string;
  cause?: unknown;
  errors?: ErrorValue[];
};
type LogOutput = (line: string) => void;

const requestLog = new AsyncLocalStorage<RequestLog>();
const FIELD_ORDER = "tool ok method path status ms actor ip reason component workspaceId requestId".split(
  " ",
);

let stdout: ReturnType<typeof pino.destination> | undefined;

function outputStream(): ReturnType<typeof pino.destination> {
  stdout ??= pino.destination({ dest: 1, sync: true });
  return stdout;
}

/** Live binding: silent until `configureLogging` runs. */
export let log: Logger = pino({ level: "silent", enabled: false }, { write() {} });

function isControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

function escapeControl(char: string): string {
  if (char === "\n") return "\\n";
  if (char === "\r") return "\\r";
  if (char === "\t") return "\\t";
  return `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

function formatString(value: string): string {
  let quoted = value === "";
  let out = "";
  for (const char of value) {
    if (char === '"' || char === "\\") {
      quoted = true;
      out += `\\${char}`;
    } else if (isControl(char)) {
      quoted = true;
      out += escapeControl(char);
    } else {
      if (char === "=" || char.trim() === "") quoted = true;
      out += char;
    }
  }
  return quoted ? `"${out}"` : out;
}

function formatFieldValue(value: unknown): string {
  if (typeof value === "string") return formatString(value);
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    value === null
  ) {
    return String(value);
  }
  try {
    return formatString(JSON.stringify(value) ?? String(value));
  } catch {
    return formatString(String(value));
  }
}

const CONNECTION_STRING_RE = /postgres(?:ql)?:\/\/[^\s"'`]+/gi;
const KEYWORD_PASSWORD_RE = /(\bpassword\s*=\s*)(?:'(?:[^'\\]|\\.)*'|\S+)/gi;
const PARAMS_TAIL_RE = /\nparams:[\s\S]*$/;

/** Removes a database address or keyword password from text before it reaches a log line. */
function scrubSecrets(text: string): string {
  return text.replace(CONNECTION_STRING_RE, "[database url]").replace(KEYWORD_PASSWORD_RE, "$1[redacted]");
}

function scrubMessage(text: string): string {
  return scrubSecrets(text.replace(PARAMS_TAIL_RE, ""));
}

/**
 * Async drivers wrap failed queries with query and params; log only the query, never the params. What
 * Postgres says about a value it cannot read (class 22) ends with that value, which stays out too.
 */
function sanitizedError(err: Error): { message: string; stack?: string } {
  const { query, code, ...rest } = err as Error & { query?: unknown; params?: unknown; code?: unknown };
  const isQuery = typeof query === "string" && "params" in rest;
  if (isQuery || (typeof code === "string" && /^22[0-9A-Z]{3}$/.test(code))) {
    const atLines = (err.stack ?? "").split(/\r?\n/).filter((line) => line.startsWith("    at "));
    return {
      message: scrubSecrets(isQuery ? `Failed query: ${query}` : err.message.replace(/: ".*$/s, "")),
      ...(atLines.length > 0 ? { stack: scrubSecrets(atLines.join("\n")) } : {}),
    };
  }
  return {
    message: scrubMessage(err.message),
    ...(err.stack ? { stack: scrubSecrets(err.stack.replace(PARAMS_TAIL_RE, "")) } : {}),
  };
}

function serializeError(value: unknown, seen = new WeakSet<object>()): ErrorValue {
  if (!(value instanceof Error)) {
    if (typeof value === "string") return { type: "Error", message: scrubSecrets(value) };
    if (value === null || value === undefined) return { type: String(value), message: String(value) };
    if (typeof value !== "object") return { type: typeof value, message: String(value) };
    const record = value as Record<string, unknown>;
    const type = value.constructor?.name || "Object";
    const code = record.code;
    const message = typeof record.message === "string" ? scrubMessage(record.message) : type;
    return {
      type,
      message,
      ...(code !== undefined ? { code } : {}),
    };
  }
  const type = value.name && value.name !== "Error" ? value.name : value.constructor?.name || "Error";
  if (seen.has(value)) return { type, message: "[circular]" };
  seen.add(value);
  const { message, stack } = sanitizedError(value);
  const code = (value as { code?: unknown }).code;
  const aggregate = (value as { errors?: unknown }).errors;
  const errors = Array.isArray(aggregate) ? aggregate.map((inner) => serializeError(inner, seen)) : undefined;
  return {
    type,
    message,
    ...(code !== undefined ? { code } : {}),
    ...(stack !== undefined ? { stack } : {}),
    ...(value.cause !== undefined ? { cause: serializeError(value.cause, seen) } : {}),
    ...(errors && errors.length > 0 ? { errors } : {}),
  };
}

function errorSummary(err: unknown): string {
  if (!err || typeof err !== "object") return formatFieldValue(err);
  const { type = "Error", message, code } = err as Partial<ErrorValue>;
  const text = typeof message === "string" ? message : formatFieldValue(message);
  return formatString(`${String(type)}: ${text}${code !== undefined ? ` (${String(code)})` : ""}`);
}

function appendStackLines(err: unknown, lines: string[]): void {
  if (!err || typeof err !== "object") return;
  const value = err as ErrorValue;
  if (typeof value.stack === "string") {
    // The first lines repeat the message, which comes from outside and could pass for a log line.
    for (const line of value.stack.split(/\r?\n/)) {
      if (!line.startsWith("    at ")) continue;
      lines.push([...line].map((char) => (isControl(char) ? escapeControl(char) : char)).join(""));
    }
  }
  if (value.cause !== undefined) {
    lines.push(`caused by ${errorSummary(value.cause)}`);
    appendStackLines(value.cause, lines);
  }
  if (Array.isArray(value.errors)) {
    for (const inner of value.errors) {
      lines.push(`inner error: ${errorSummary(inner)}`);
      appendStackLines(inner, lines);
    }
  }
}

function formatTextLine(line: string): string {
  const record = JSON.parse(line) as Record<string, unknown>;
  const { level, time, msg, err, ...rest } = record;
  const message = typeof msg === "string" ? msg : msg === undefined ? "" : formatFieldValue(msg);
  const keys = Object.keys(rest).filter((key) => rest[key] !== undefined);
  const ordered = [
    ...FIELD_ORDER.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !FIELD_ORDER.includes(key)).sort(),
  ];
  const fields = ordered.map((key) => `${key}=${formatFieldValue(rest[key])}`);
  if (err !== undefined) fields.push(`err=${errorSummary(err)}`);
  const [firstLine = "", ...remaining] = message.split("\n");
  let text = [String(time ?? ""), String(level ?? ""), firstLine, ...fields].join(" ");
  if (remaining.length > 0) text += `\n${remaining.join("\n")}`;
  if (err !== undefined) {
    const stackLines: string[] = [];
    appendStackLines(err, stackLines);
    if (stackLines.length > 0) text += `\n${stackLines.join("\n")}`;
  }
  return `${text}\n`;
}

function buildLogger(level: LogLevel, format: LogFormat, write?: LogOutput): Logger {
  const output: LogOutput = write ?? ((line) => outputStream().write(line));
  const options: pino.LoggerOptions = {
    level,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    mixin: () => {
      const store = requestLog.getStore();
      if (!store) return {};
      const { requestId, actor, workspaceId } = store;
      return { requestId, ...(actor ? { actor } : {}), ...(workspaceId ? { workspaceId } : {}) };
    },
    serializers: { err: (value: unknown) => serializeError(value) },
  };
  const destination: pino.DestinationStream =
    format === "text"
      ? { write: (chunk: string) => output(formatTextLine(chunk)) }
      : write
        ? { write: (chunk: string) => write(chunk) }
        : outputStream();
  return pino(options, destination);
}

export function configureLogging(opts: {
  level: LogLevel;
  format: LogFormat;
  /** Test hook: receives each complete output line without writing to stdout. */
  write?: LogOutput;
}): void {
  log = buildLogger(opts.level, opts.format, opts.write);
}

export function runWithRequest<T>(requestId: string, fn: () => T): T {
  return requestLog.run({ requestId }, fn);
}

export function withoutRequest<T>(fn: () => T): T {
  return requestLog.exit(fn);
}

export function setActor(actor: string): void {
  const store = requestLog.getStore();
  if (store) store.actor = actor;
}

/** The workspace of the request, by id: a name or address would say whose log this is. */
export function setWorkspace(workspaceId: string): void {
  const store = requestLog.getStore();
  if (store) store.workspaceId = workspaceId;
}

const MAX_LOGGED_PATH = 300;

/** A path for the log, without the address of the workspace in it, and no longer than one can read. */
export function loggedPath(full: string): string {
  const path = full.length > MAX_LOGGED_PATH ? `${full.slice(0, MAX_LOGGED_PATH)}…` : full;
  if (path.startsWith("/api/")) {
    return path.replace(/^(\/api\/v1\/workspaces\/)[^/]+/, "$1:workspace");
  }
  const [, first = ""] = path.split("/");
  const isOwn = !first || RESERVED_SLUGS.has(first) || first.includes(".");
  return isOwn ? path : path.replace(/^\/[^/]+/, "/:workspace");
}

export function withRequestId(message: string): string {
  const requestId = requestLog.getStore()?.requestId;
  return requestId ? `${message} (request ${requestId})` : message;
}
