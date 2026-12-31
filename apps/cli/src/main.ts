#!/usr/bin/env -S tsx
import { readFileSync } from "node:fs";
import { printHelp } from "./args";
import * as add from "./commands/add";
import * as attach from "./commands/attach";
import * as boards from "./commands/boards";
import * as comment from "./commands/comment";
import * as comments from "./commands/comments";
import * as done from "./commands/done";
import * as edit from "./commands/edit";
import * as files from "./commands/files";
import * as home from "./commands/home";
import * as login from "./commands/login";
import * as ls from "./commands/ls";
import * as move from "./commands/move";
import * as prompt from "./commands/prompt";
import * as props from "./commands/props";
import * as reopen from "./commands/reopen";
import * as rm from "./commands/rm";
import * as show from "./commands/show";
import * as users from "./commands/users";
import * as workspaces from "./commands/workspaces";
import { describeError, UsageError } from "./errors";
import { printableText } from "./format";

type Command = {
  run: (args: string[]) => Promise<unknown>;
  help: string;
};

const COMMANDS: Record<string, Command> = {
  login,
  boards,
  props,
  ls,
  show,
  add,
  edit,
  move,
  done,
  reopen,
  rm,
  comment,
  comments,
  attach,
  files,
  prompt,
  home,
  users,
  workspaces,
};

const GLOBAL_HELP = `Usage: taskboard <command> [options]

Commands:
  login      Save an agent key for a workspace
  workspaces List the saved workspaces, or choose one
  boards     List boards
  props      List a board's custom properties
  ls         List tasks
  show       Show a task
  add        Add a task
  edit       Edit a task
  move       Move a task to a stage
  done       Complete tasks
  reopen     Reopen a task
  rm         Delete a task
  comment    Add a comment
  comments   List comments
  attach     Attach files to a task
  files      List, download or remove files
  prompt     Print a ready-to-paste prompt for an agent
  home       Overdue / today / upcoming summary
  users      List people who can be assigned tasks

Global options:
  -w, --workspace <name>
                    A saved workspace; with a key given directly, the address it must be for
  --json            Output raw JSON (for scripts and agents)
  --url <url>       Server URL (overrides TASKBOARD_URL and config)
  --token <token>   Agent key (overrides TASKBOARD_TOKEN and config)
  -h, --help        Show help (also per command)
  --version         Show version

Environment:
  TASKBOARD_URL, TASKBOARD_TOKEN, TASKBOARD_WORKSPACE
  Config file: $XDG_CONFIG_HOME/taskboard/config.json (default ~/.config/taskboard/config.json)

Run 'taskboard <command> --help' for command options.`;

function version(): string {
  for (const url of [
    new URL("./package.json", import.meta.url),
    new URL("../../../package.json", import.meta.url),
  ]) {
    try {
      const pkg = JSON.parse(readFileSync(url, "utf8")) as { version?: unknown };
      if (typeof pkg.version === "string" && pkg.version) return pkg.version;
    } catch {
      // Try the next location: bundled image beside the entry or source checkout root.
    }
  }
  return "0.0.0";
}

function splitArgv(argv: string[]): {
  command?: string;
  args: string[];
  help: boolean;
  version: boolean;
} {
  const prefix: string[] = [];
  let help = false;
  let showVersion = false;
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index] ?? "";
    if (arg === "--version" || arg === "-v") {
      showVersion = true;
      index += 1;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      index += 1;
      continue;
    }
    if (arg === "--json") {
      prefix.push(arg);
      index += 1;
      continue;
    }
    if (arg === "--url" || arg === "--token" || arg === "--workspace" || arg === "-w") {
      const value = argv[index + 1];
      if (value === undefined) throw new UsageError(`Option ${arg} requires a value`);
      prefix.push(arg, value);
      index += 2;
      continue;
    }
    if (/^--(url|token|workspace)=/.test(arg)) {
      prefix.push(arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
    return { command: arg, args: [...prefix, ...argv.slice(index + 1)], help, version: showVersion };
  }
  return { command: undefined, args: prefix, help, version: showVersion };
}

async function main(argv: string[]): Promise<number> {
  try {
    const parsed = splitArgv(argv);
    if (parsed.version) {
      process.stdout.write(`taskboard ${version()}\n`);
      return 0;
    }
    if (parsed.help && !parsed.command) {
      printHelp(GLOBAL_HELP);
      return 0;
    }
    if (parsed.help) {
      printHelp(GLOBAL_HELP);
      return 0;
    }
    if (!parsed.command) {
      printHelp(GLOBAL_HELP);
      return 2;
    }
    const command = COMMANDS[parsed.command];
    if (!command) {
      throw new UsageError(
        `Unknown command "${parsed.command}". Run 'taskboard --help' for a list of commands.`,
      );
    }
    const result = await command.run(parsed.args);
    return typeof result === "number" ? result : 0;
  } catch (err) {
    const { message, exitCode } = describeError(err);
    // What the server says may repeat what somebody wrote.
    process.stderr.write(`error: ${printableText(message)}\n`);
    return exitCode;
  }
}

process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") process.exit(0);
  throw err;
});

process.exitCode = await main(process.argv.slice(2));
