import { realpathSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { databaseUrlFromEnv, migrationsDirFromEnv } from "@taskboard/config";
import { closeDb, openDb } from "@taskboard/core";
import { bootstrapUser, listUsers, setUserCredentials, updateUserAdmin } from "@taskboard/platform";
import "./accountState";

function printUserSetHelp(): void {
  console.log("Usage: pnpm --filter @taskboard/server user:set [options]");
  console.log("Creates the first account or changes an existing one.");
  console.log("  --user NAME_OR_EMAIL   Pick the account (default: the owner)");
  console.log("  --username NAME        Set or change the username");
  console.log("  --email EMAIL          Set or change the email address");
  console.log("  --enable               Enable the account");
  console.log("  --password             Ask for a new password");
  console.log(
    "The password is asked for when creating an account, with --password, or when nothing else was asked for.",
  );
  console.log("It is read from the terminal (hidden) or one line from stdin, never passed as an argument.");
}

type UserSetArgs = {
  user?: string;
  username?: string;
  email?: string;
  enable: boolean;
  passwordFlag: boolean;
};

function parseUserSetArgs(argv: string[]): UserSetArgs {
  const args: UserSetArgs = { enable: false, passwordFlag: false };
  const valueFor = (flag: string, index: number): [string, number] => {
    const inline = argv[index]?.startsWith(`${flag}=`)
      ? (argv[index] as string).slice(flag.length + 1)
      : undefined;
    if (inline !== undefined) {
      if (!inline) throw new Error(`${flag} needs a value`);
      return [inline, index];
    }
    const value = argv[++index];
    if (!value) throw new Error(`${flag} needs a value`);
    return [value, index];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--user" || arg?.startsWith("--user=")) {
      const [value, next] = valueFor("--user", i);
      args.user = value;
      i = next;
    } else if (arg === "--username" || arg?.startsWith("--username=")) {
      const [value, next] = valueFor("--username", i);
      args.username = value;
      i = next;
    } else if (arg === "--email" || arg?.startsWith("--email=")) {
      const [value, next] = valueFor("--email", i);
      args.email = value;
      i = next;
    } else if (arg === "--enable") {
      args.enable = true;
    } else if (arg === "--password") {
      args.passwordFlag = true;
    } else if (arg?.startsWith("--password=")) {
      throw new Error("--password does not take a value; enter it at the prompt or on stdin");
    } else if (arg === "--help" || arg === "-h") {
      printUserSetHelp();
      process.exit(0);
    } else {
      throw new Error("Unknown argument.");
    }
  }
  return args;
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

type UserSetDeps = { databaseUrl?: string; readPassword?: () => Promise<string> };

/** Runs the command; tests pass their own database and answer to the password prompt. */
export async function runUserSet(argv: string[], deps: UserSetDeps = {}): Promise<void> {
  const args = parseUserSetArgs(argv);
  const databaseUrl = deps.databaseUrl ?? databaseUrlFromEnv();
  const askPassword = deps.readPassword ?? readPassword;
  const migrationsDir = migrationsDirFromEnv();
  const db = await openDb(databaseUrl, migrationsDir ? { migrationsFolder: migrationsDir } : {});
  try {
    const accounts = await listUsers(db);
    if (accounts.length === 0) {
      if (args.user !== undefined)
        throw new Error("No account exists yet; omit --user to create the first account.");
      if (args.username === undefined || args.email === undefined) {
        throw new Error("Creating the first account needs --username NAME and --email EMAIL.");
      }
      const password = await askPassword();
      if (!password) throw new Error("No password given");
      const user = await bootstrapUser(db, {
        username: args.username,
        email: args.email,
        password,
      });
      if (!user) throw new Error("An account was created meanwhile. Run this again to change it.");
      console.log(`Created user "${user.username}".`);
      return;
    }

    let account: (typeof accounts)[number] | undefined;
    if (args.user !== undefined) {
      const needle = args.user.trim().toLowerCase();
      account = accounts.find(
        (user) => user.username.toLowerCase() === needle || user.email.toLowerCase() === needle,
      );
      if (!account) throw new Error("No account matches that name or email.");
    } else {
      account = accounts.find((user) => user.role === "owner");
      if (!account) throw new Error("No owner account exists. Use --user NAME_OR_EMAIL to pick an account.");
    }

    const askedProfile = args.username !== undefined || args.email !== undefined;
    const needsPassword = args.passwordFlag || (!askedProfile && !args.enable);
    let password: string | undefined;
    if (needsPassword) {
      password = await askPassword();
      if (!password) throw new Error("No password given");
    }

    if (args.username !== undefined || args.email !== undefined || password !== undefined) {
      account = await setUserCredentials(db, account.id, {
        ...(args.username !== undefined ? { username: args.username } : {}),
        ...(args.email !== undefined ? { email: args.email } : {}),
        ...(password !== undefined ? { password } : {}),
      });
    }
    if (args.enable) {
      account = await updateUserAdmin(
        db,
        account.id,
        { disabled: false },
        { actorId: account.id, local: true },
      );
    }
    console.log(`Updated user "${account.username}".`);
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

/** What the command prints when it fails: every cause, without addresses or passwords. */
export function errorMessage(err: unknown): string {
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

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((err: unknown) => {
    console.error(errorMessage(err));
    process.exit(1);
  });
}
