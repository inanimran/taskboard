import type { BoardListResult, BoardStage, Label, MeResponse, Task, UserListItem } from "@taskboard/client";
import type { CommandContext } from "./context";
import { CliError } from "./errors";

type BoardWithCounts = BoardListResult[number];

export type Resolver = {
  boards(): Promise<BoardListResult>;
  stages(boardId: string): Promise<BoardStage[]>;
  labels(boardId: string): Promise<Label[]>;
  users(): Promise<UserListItem[]>;
  me(): Promise<MeResponse>;
};

export function createResolver({ client, server }: Pick<CommandContext, "client" | "server">): Resolver {
  let boardsPromise: Promise<BoardListResult> | undefined;
  let usersPromise: Promise<UserListItem[]> | undefined;
  let mePromise: Promise<MeResponse> | undefined;
  const stagesCache = new Map<string, Promise<BoardStage[]>>();
  const labelsCache = new Map<string, Promise<Label[]>>();
  return {
    boards: () => {
      boardsPromise ??= client.boards.list();
      return boardsPromise;
    },
    stages: (boardId) => {
      let pending = stagesCache.get(boardId);
      if (!pending) {
        pending = client.stages.list(boardId);
        stagesCache.set(boardId, pending);
      }
      return pending;
    },
    labels: (boardId) => {
      let pending = labelsCache.get(boardId);
      if (!pending) {
        pending = client.labels.list(boardId);
        labelsCache.set(boardId, pending);
      }
      return pending;
    },
    users: () => {
      usersPromise ??= client.members.list();
      return usersPromise;
    },
    me: () => {
      mePromise ??= server.auth.me();
      return mePromise;
    },
  };
}

export function pickBoard(boards: BoardListResult, ref: string): BoardWithCounts {
  const needle = ref.trim().toLowerCase();
  const match =
    boards.find((board) => board.id === ref) ??
    boards.find((board) => board.key.toLowerCase() === needle) ??
    boards.find((board) => board.name.toLowerCase() === needle);
  if (match) return match;
  const valid = boards.length
    ? boards.map((board) => `${board.key} (${board.name})`).join(", ")
    : "(no boards)";
  throw new CliError(`Unknown board "${ref}". Valid boards: ${valid}`);
}

export function pickStage(stages: BoardStage[], ref: string, boardLabel = "this board"): BoardStage {
  const needle = ref.trim().toLowerCase();
  const match =
    stages.find((stage) => stage.id === ref) ?? stages.find((stage) => stage.name.toLowerCase() === needle);
  if (match) return match;
  const valid = stages.length ? stages.map((stage) => stage.name).join(", ") : "(no stages)";
  throw new CliError(`Unknown stage "${ref}" on ${boardLabel}. Valid stages: ${valid}`);
}

export function pickLabel(labels: Label[], ref: string, boardLabel = "this board"): Label {
  const needle = ref.trim().toLowerCase();
  const match =
    labels.find((label) => label.id === ref) ?? labels.find((label) => label.name.toLowerCase() === needle);
  if (match) return match;
  const valid = labels.length ? labels.map((label) => label.name).join(", ") : "(no labels)";
  throw new CliError(`Unknown label "${ref}" on ${boardLabel}. Valid labels: ${valid}`);
}

export type ResolveAssigneeOptions = {
  allowNone?: boolean;
  allowUnassigned?: boolean;
  allowDisabled?: boolean;
};

/** Resolves a person by username or id, "me"/"owner" (the key's owner), "none" or "unassigned". */
export async function resolveAssignee(
  resolver: Resolver,
  ref: string,
  opts: ResolveAssigneeOptions = {},
): Promise<string | null> {
  const raw = ref.trim();
  const needle = raw.startsWith("@") ? raw.slice(1) : raw;
  const lower = needle.toLowerCase();
  if (!needle) throw new CliError("Assignee cannot be empty");
  if (opts.allowNone && lower === "none") return null;
  if (opts.allowUnassigned && lower === "unassigned") return "unassigned";
  if (lower === "me" || lower === "owner") {
    const me = await resolver.me();
    const id = me.user?.id ?? me.token?.userId;
    if (!id) throw new CliError("Could not find the account that owns this API token");
    return id;
  }
  const users = await resolver.users();
  const found =
    users.find((user) => user.id === needle) ?? users.find((user) => user.username.toLowerCase() === lower);
  const active = users
    .filter((user) => !user.disabled)
    .map((user) => user.username)
    .join(", ");
  if (!found) {
    throw new CliError(`Unknown person "${needle}". Active people: ${active || "(none)"}`);
  }
  if (found.disabled && !opts.allowDisabled) {
    throw new CliError(`Person "${found.username}" is turned off. Active people: ${active || "(none)"}`);
  }
  return found.id;
}

export async function resolveBoard(resolver: Resolver, ref: string): Promise<BoardWithCounts> {
  return pickBoard(await resolver.boards(), ref);
}

export async function resolveDefaultBoard(resolver: Resolver): Promise<BoardWithCounts | undefined> {
  const boards = await resolver.boards();
  return boards.find((item) => item.isDefault) ?? boards[0];
}

export async function resolveStageOnBoard(
  resolver: Resolver,
  board: BoardWithCounts,
  ref: string,
): Promise<BoardStage> {
  return pickStage(await resolver.stages(board.id), ref, `board ${board.key}`);
}

export async function resolveLabelOnBoard(
  resolver: Resolver,
  board: BoardWithCounts,
  ref: string,
): Promise<Label> {
  return pickLabel(await resolver.labels(board.id), ref, `board ${board.key}`);
}

export async function resolveStageAnyBoard(
  resolver: Resolver,
  ref: string,
): Promise<{ stage: BoardStage; board: BoardWithCounts }> {
  const boards = await resolver.boards();
  const needle = ref.trim().toLowerCase();
  const matches: { stage: BoardStage; board: BoardWithCounts }[] = [];
  const all = await Promise.all(
    boards.map(async (board) => ({ board, stages: await resolver.stages(board.id) })),
  );
  for (const { board, stages } of all) {
    const stage =
      stages.find((item) => item.id === ref) ?? stages.find((item) => item.name.toLowerCase() === needle);
    if (stage) matches.push({ stage, board });
  }
  const only = matches[0];
  if (matches.length === 1 && only) return only;
  if (matches.length > 1) {
    throw new CliError(
      `Stage "${ref}" exists on several boards (${matches.map((match) => match.board.key).join(", ")}); pass --board.`,
    );
  }
  const valid = all
    .filter(({ stages }) => stages.length > 0)
    .map(({ board, stages }) => `${board.key}: ${stages.map((stage) => stage.name).join(", ")}`);
  throw new CliError(`Unknown stage "${ref}". Valid stages: ${valid.length ? valid.join("; ") : "(none)"}`);
}

export async function resolveLabelAnyBoard(
  resolver: Resolver,
  ref: string,
): Promise<{ label: Label; board: BoardWithCounts }> {
  const boards = await resolver.boards();
  const needle = ref.trim().toLowerCase();
  const matches: { label: Label; board: BoardWithCounts }[] = [];
  const all = await Promise.all(
    boards.map(async (board) => ({ board, labels: await resolver.labels(board.id) })),
  );
  for (const { board, labels } of all) {
    const label =
      labels.find((item) => item.id === ref) ?? labels.find((item) => item.name.toLowerCase() === needle);
    if (label) matches.push({ label, board });
  }
  const only = matches[0];
  if (matches.length === 1 && only) return only;
  if (matches.length > 1) {
    throw new CliError(
      `Label "${ref}" exists on several boards (${matches.map((match) => match.board.key).join(", ")}); pass --board.`,
    );
  }
  const valid = all
    .filter(({ labels }) => labels.length > 0)
    .map(({ board, labels }) => `${board.key}: ${labels.map((label) => label.name).join(", ")}`);
  throw new CliError(`Unknown label "${ref}". Valid labels: ${valid.length ? valid.join("; ") : "(none)"}`);
}

export async function stageNameMap(resolver: Resolver, tasks: Task[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const boardIds = [...new Set(tasks.map((task) => task.boardId))];
  await Promise.all(
    boardIds.map(async (boardId) => {
      const stages = await resolver.stages(boardId);
      for (const stage of stages) names.set(stage.id, stage.name);
    }),
  );
  return names;
}
