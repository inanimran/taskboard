import type { BoardStage } from "@taskboard/client";
import { type CliOptions, commonFlags, commonOptions, flagString, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { CliError, UsageError } from "../errors";
import { writeJson } from "../format";
import { createResolver, resolveBoard, resolveStageOnBoard } from "../resolve";

export const help = `Usage: taskboard move KEY-N --stage NAME [options]

Move a task to another stage (optionally on another board).

Options:
  --stage NAME       Target stage name (required)
  --board KEY        Target board key (defaults to the task's board)
  --json             Output raw JSON
  --url <url>        Server URL
  --token <token>    API token
  -h, --help         Show help`;

const moveOptions = {
  ...commonOptions,
  stage: { type: "string" },
  board: { type: "string" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, moveOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const key = positionals[0];
  if (!key) throw new UsageError("move requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("move takes one task identifier");
  const stageRef = flagString(values, "stage");
  if (!stageRef) throw new UsageError("move requires --stage NAME");
  const boardRef = flagString(values, "board");
  const ctx = await createContext(flags);
  const task = await ctx.client.tasks.get(key);
  const resolver = createResolver(ctx.client);
  let targetBoardId: string | undefined;
  let stage: BoardStage;
  if (boardRef) {
    const board = await resolveBoard(resolver, boardRef);
    targetBoardId = board.id;
    stage = await resolveStageOnBoard(resolver, board, stageRef);
  } else {
    const boards = await resolver.boards();
    const board = boards.find((item) => item.id === task.boardId);
    if (!board) throw new CliError(`Board for task ${task.identifier} was not found`);
    stage = await resolveStageOnBoard(resolver, board, stageRef);
  }
  const moved = await ctx.client.tasks.move(
    key,
    targetBoardId ? { boardId: targetBoardId, stageId: stage.id } : { stageId: stage.id },
  );
  if (ctx.json) {
    writeJson(moved);
    return;
  }
  process.stdout.write(`Moved ${moved.identifier} to ${stage.name}\n`);
}
