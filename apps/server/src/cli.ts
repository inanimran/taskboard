import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { dataDirFromEnv, migrationsDirFromEnv } from "@taskboard/config";
import { closeDb, openDb } from "@taskboard/core";
import { bootstrapUser, hasUser, setUserCredentials } from "@taskboard/platform";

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
  const dataDir = dataDirFromEnv();
  const migrationsDir = migrationsDirFromEnv();
  const db = openDb(
    resolve(dataDir, "taskboard.db"),
    migrationsDir ? { migrationsFolder: migrationsDir } : {},
  );
  try {
    if (!hasUser(db)) {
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
    const password = await readPassword();
    if (!password) throw new Error("No password given");
    const user = await setUserCredentials(db, {
      ...(username !== undefined ? { username } : {}),
      password,
    });
    console.log(`Updated credentials for user "${user.username}".`);
  } finally {
    closeDb(db);
  }
}

async function main() {
  let argv = process.argv.slice(2);
  if (argv[0] === "--") argv = argv.slice(1);
  await runUserSet(argv);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
