#!/usr/bin/env -S tsx
import { readFileSync } from "node:fs";
import { TaskboardApiError } from "@taskboard/client";
import { printHelp } from "./args";
import * as add from "./commands/add";
import * as boards from "./commands/boards";
import * as comment from "./commands/comment";
import * as comments from "./commands/comments";
import * as done from "./commands/done";
import * as edit from "./commands/edit";
import * as home from "./commands/home";
import * as login from "./commands/login";
import * as ls from "./commands/ls";
import * as move from "./commands/move";
import * as prompt from "./commands/prompt";
import * as props from "./commands/props";
import * as reopen from "./commands/reopen";
import * as rm from "./commands/rm";
import * as show from "./commands/show";
import { CliError, UsageError } from "./errors";

type Command = {
  run: (args: string[]) => Promise<void>;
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
  prompt,
  home,
};

const GLOBAL_HELP = `Usage: taskboard <command> [options]

Commands:
  login      Verify and save server URL and API token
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
  prompt     Print a ready-to-paste prompt for an agent
  home       Overdue / today / upcoming summary

Global options:
  --json            Output raw JSON (for scripts and agents)
  --url <url>       Server URL (overrides TASKBOARD_URL and config)
  --token <token>   API token (overrides TASKBOARD_TOKEN and config)
  -h, --help        Show help (also per command)
  --version         Show version

Environment:
  TASKBOARD_URL, TASKBOARD_TOKEN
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
  return "0.1.0";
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
    if (arg === "--url" || arg === "--token") {
      const value = argv[index + 1];
      if (value === undefined) throw new UsageError(`Option ${arg} requires a value`);
      prefix.push(arg, value);
      index += 2;
      continue;
    }
    if (arg.startsWith("--url=") || arg.startsWith("--token=")) {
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
    await command.run(parsed.args);
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 2;
    }
    if (err instanceof TaskboardApiError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 1;
    }
    if (err instanceof CliError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 1;
    }
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
