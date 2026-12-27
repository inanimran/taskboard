import { TaskboardApiError } from "@taskboard/client";

/** A user-facing failure (bad input, missing config, ...); exits with status 1. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

/** Bad command-line usage; exits with status 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** The message and exit code for an error escaping a command. */
export function describeError(err: unknown): { message: string; exitCode: number } {
  if (err instanceof UsageError) return { message: err.message, exitCode: 2 };
  if (err instanceof TaskboardApiError) {
    const message =
      err.status === 0 && err.code === "network" && err.url
        ? `Could not reach taskboard at ${err.url}. Is the server running?`
        : err.message;
    return { message, exitCode: 1 };
  }
  if (err instanceof CliError) return { message: err.message, exitCode: 1 };
  return { message: err instanceof Error ? err.message : String(err), exitCode: 1 };
}
