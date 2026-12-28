import { createInterface } from "node:readline/promises";
import { databaseUrlFromEnv, migrationsDirFromEnv } from "@taskboard/config";
import { closeDb, openDb } from "@taskboard/core";
import { bootstrapUser, listUsers, setUserCredentials } from "@taskboard/platform";

function printUserSetHelp(): void {
  console.log("Usage: pnpm --filter @taskboard/server user:set [--username NAME]");
  console.log("Creates the account when none exists (needs --username), otherwise updates it.");
  console.log("Reads the new password from the terminal (hidden) or one line from stdin.");
}

function parseUserSetArgs(argv: string[]): { username?: string } {
  let username: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--username") {
      username = argv[++i];
      if (!username) throw new Error("--username needs a value");
    } else if (arg?.startsWith("--username=")) {
      username = arg.slice("--username=".length);
      if (!username) throw new Error("--username needs a value");
    } else if (arg === "--help" || arg === "-h") {
      printUserSetHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { username };
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    try {
      for await (const line of rl) return line.replace(/\r$/, "");
      return "";
    } finally {
      rl.close();
    }
  }

  process.stdout.write("Password: ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");

  return new Promise((resolvePassword, reject) => {
    let value = "";
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolvePassword(value);
          return;
        }
        if (char === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          reject(new Error("aborted"));
          return;
        }
        if (char === "\u007f" || char === "\b") {
          if (value) value = value.slice(0, -1);
          continue;
        }
        if (char === "\u0004") {
          cleanup();
          process.stdout.write("\n");
          resolvePassword(value);
          return;
        }
        value += char;
      }
    };
    process.stdin.on("data", onData);
  });
}

async function runUserSet(argv: string[]): Promise<void> {
  const { username } = parseUserSetArgs(argv);
  const databaseUrl = databaseUrlFromEnv();
  const migrationsDir = migrationsDirFromEnv();
  const db = await openDb(databaseUrl, migrationsDir ? { migrationsFolder: migrationsDir } : {});
  try {
    const accounts = await listUsers(db);
    if (accounts.length === 0) {
      if (username === undefined) {
        throw new Error("No account exists yet. Run with --username NAME to create the account.");
      }
      const password = await readPassword();
      if (!password) throw new Error("No password given");
      const user = await bootstrapUser(db, { username, password });
      if (!user) throw new Error("An account was created meanwhile. Run this again to change it.");
      console.log(`Created user "${user.username}".`);
      return;
    }
    if (accounts.length > 1) {
      throw new Error(
        `There are ${accounts.length} accounts. user:set changes credentials only when a single account exists.`,
      );
    }
    const account = accounts[0];
    if (!account) throw new Error("No account exists yet.");
    const password = await readPassword();
    if (!password) throw new Error("No password given");
    const user = await setUserCredentials(db, account.id, {
      ...(username !== undefined ? { username } : {}),
      password,
    });
    console.log(`Updated credentials for user "${user.username}".`);
  } finally {
    await closeDb(db);
  }
}

const CONNECTION_STRING_RE = /postgres(?:ql)?:\/\/[^\s"'`]+/gi;
const KEYWORD_PASSWORD_RE = /(\bpassword\s*=\s*)(?:'(?:[^'\\]|\\.)*'|\S+)/gi;
const PARAMS_TAIL_RE = /\nparams:[\s\S]*$/;

function sanitizeMessage(text: string): string {
  return text
    .replace(PARAMS_TAIL_RE, "")
    .replace(CONNECTION_STRING_RE, "[database url]")
    .replace(KEYWORD_PASSWORD_RE, "$1[redacted]");
}

function errorMessage(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (value instanceof Error) {
      if (seen.has(value)) return;
      seen.add(value);
      if (value.message) parts.push(sanitizeMessage(value.message));
      const errors = (value as unknown as { errors?: unknown }).errors;
      if (Array.isArray(errors)) {
        for (const inner of errors) visit(inner);
      }
      if (value.cause !== undefined) visit(value.cause);
    } else if (value !== undefined && value !== null) {
      parts.push(sanitizeMessage(String(value)));
    }
  };
  visit(err);
  if (!parts.length && err instanceof Error) return sanitizeMessage(err.name || "Error");
  return parts.join("; ");
}

async function main() {
  let argv = process.argv.slice(2);
  if (argv[0] === "--") argv = argv.slice(1);
  await runUserSet(argv);
}

main().catch((err: unknown) => {
  console.error(errorMessage(err));
  process.exit(1);
});
