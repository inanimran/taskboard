import {
  accountsDb,
  type Board,
  type BoardProperty,
  type BoardStage,
  type Ctx,
  findStageByName,
  getBoard,
  getStage,
  getTask,
  type Label,
  listBoards,
  listLabels,
  listProperties,
  listStages,
  requireBoard,
  resolveBoardId,
  ServiceError,
  type Task,
} from "@taskboard/core";
import { getUser, listUsers } from "@taskboard/platform";

export async function requireTask(ctx: Ctx, ref: string): Promise<Task> {
  const task = await getTask(ctx, ref);
  if (!task) throw new ServiceError("not_found", `Task not found: ${ref}`);
  return task;
}

export type AssigneeResolution = { kind: "user"; id: string; username: string } | { kind: "unassigned" };

function activeUsernames(users: Awaited<ReturnType<typeof listUsers>>): string {
  return (
    users
      .filter((user) => user.disabledAt === null)
      .map((user) => user.username)
      .sort()
      .join(", ") || "(none)"
  );
}

/**
 * Resolves a person by username, id, leading @, "me"/"owner" (the key's owner) or "unassigned".
 * Unknown and turned-off names fail with the choices listed.
 */
export async function resolveAssignee(
  ctx: Ctx,
  ref: string,
  opts: { allowDisabled?: boolean; allowUnassigned?: boolean } = {},
): Promise<AssigneeResolution> {
  const raw = ref.trim();
  const needle = raw.startsWith("@") ? raw.slice(1) : raw;
  const lower = needle.toLowerCase();
  if (!needle) throw new ServiceError("invalid", 'assignee: enter a username, a user id, or "me"');
  if (lower === "me" || lower === "owner") {
    if (!ctx.userId) throw new ServiceError("not_found", "No owner for this API key");
    const owner = await getUser(accountsDb(ctx), ctx.userId);
    if (!owner) throw new ServiceError("not_found", "Owner account not found");
    if (owner.disabledAt !== null && !opts.allowDisabled) {
      const all = await listUsers(accountsDb(ctx));
      throw new ServiceError(
        "invalid",
        `assignee: "${owner.username}" is disabled. Active users: ${activeUsernames(all)}`,
      );
    }
    return { kind: "user", id: owner.id, username: owner.username };
  }
  if (opts.allowUnassigned && (lower === "unassigned" || lower === "none")) {
    return { kind: "unassigned" };
  }
  const all = await listUsers(accountsDb(ctx));
  const found =
    all.find((user) => user.id === needle) ?? all.find((user) => user.username.toLowerCase() === lower);
  if (!found) {
    throw new ServiceError("not_found", `User not found: "${needle}". Active users: ${activeUsernames(all)}`);
  }
  if (found.disabledAt !== null && !opts.allowDisabled) {
    throw new ServiceError(
      "invalid",
      `assignee: "${found.username}" is disabled. Active users: ${activeUsernames(all)}`,
    );
  }
  return { kind: "user", id: found.id, username: found.username };
}

/** Resolves an assignee for writes: undefined stays omitted, null or "unassigned" clears it. */
export async function resolveAssigneeId(
  ctx: Ctx,
  ref: string | null | undefined,
  opts: { allowDisabled?: boolean } = {},
): Promise<string | null | undefined> {
  if (ref === undefined) return undefined;
  if (ref === null) return null;
  const found = await resolveAssignee(ctx, ref, { ...opts, allowUnassigned: true });
  return found.kind === "unassigned" ? null : found.id;
}

/** Resolves a board id or key (case-insensitive). */
export async function resolveBoard(ctx: Ctx, ref: string): Promise<Board> {
  const id = await resolveBoardId(ctx, ref);
  const board = id ? await getBoard(ctx, id) : null;
  if (!board) throw new ServiceError("not_found", `Board not found: ${ref}`);
  return board;
}

const MAX_VALID_NAMES = 20;

function validNames(names: string[]): string {
  const unique = [...new Set(names)];
  if (!unique.length) return "(none)";
  const shown = unique.slice(0, MAX_VALID_NAMES).join(", ");
  return unique.length > MAX_VALID_NAMES ? `${shown}, …` : shown;
}

/** Resolves a stage by id or by name (within `boardId`, or the unique match across active boards). */
export async function resolveStage(ctx: Ctx, boardId: string | undefined, ref: string): Promise<BoardStage> {
  const resolvedBoardId = boardId ? ((await resolveBoardId(ctx, boardId)) ?? boardId) : undefined;
  const byId = await getStage(ctx, ref);
  if (byId) {
    if (resolvedBoardId && byId.boardId !== resolvedBoardId) {
      throw new ServiceError("invalid", `stage: "${ref}" is not on that board`);
    }
    return byId;
  }
  if (resolvedBoardId) {
    const found = await findStageByName(ctx, resolvedBoardId, ref);
    if (found) return found;
    const names = (await listStages(ctx, resolvedBoardId)).map((stage) => stage.name);
    throw new ServiceError("not_found", `Stage not found: "${ref}". Valid stages: ${validNames(names)}`);
  }
  const matches: BoardStage[] = [];
  for (const board of await listBoards(ctx)) {
    const found = await findStageByName(ctx, board.id, ref);
    if (found) matches.push(found);
  }
  const only = matches[0];
  if (matches.length === 1 && only) return only;
  if (matches.length > 1) {
    throw new ServiceError("invalid", `stage: "${ref}" exists on several boards; pass board`);
  }
  const names: string[] = [];
  for (const board of await listBoards(ctx)) {
    for (const stage of await listStages(ctx, board.id)) names.push(stage.name);
  }
  throw new ServiceError("not_found", `Stage not found: "${ref}". Valid stages: ${validNames(names)}`);
}

function findLabel(labels: Label[], ref: string): Label | undefined {
  const lower = ref.trim().toLowerCase();
  return (
    labels.find((label) => label.id === ref) ?? labels.find((label) => label.name.toLowerCase() === lower)
  );
}

/** Resolves one label by id or name on a board (or the unique match across boards). */
export async function resolveLabel(ctx: Ctx, boardId: string | undefined, ref: string): Promise<Label> {
  if (boardId) {
    const board = await requireBoard(ctx, boardId);
    const labels = await listLabels(ctx, board.id);
    const label = findLabel(labels, ref);
    if (!label) {
      const names = labels.map((label) => label.name);
      throw new ServiceError(
        "not_found",
        `labels: no label "${ref}" on this board; create it first with create_label. Valid labels: ${validNames(names)}`,
      );
    }
    return label;
  }
  const matches: Label[] = [];
  const boards = await listBoards(ctx, { includeArchived: true });
  for (const board of boards) {
    const label = findLabel(await listLabels(ctx, board.id), ref);
    if (label) matches.push(label);
  }
  const byId = matches.find((label) => label.id === ref);
  if (!byId && matches.length > 1) {
    throw new ServiceError("invalid", `label: "${ref}" exists on several boards; pass board`);
  }
  const picked = byId ?? matches[0];
  if (!picked) {
    const names: string[] = [];
    for (const board of boards) {
      for (const label of await listLabels(ctx, board.id)) names.push(label.name);
    }
    throw new ServiceError(
      "not_found",
      `Label not found: "${ref}"; create it first with create_label. Valid labels: ${validNames(names)}`,
    );
  }
  return picked;
}

/** Resolves label ids or names on one board (or the unique match across boards) to label ids. */
export async function resolveLabelIds(
  ctx: Ctx,
  boardId: string | undefined,
  refs: string[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    const label = await resolveLabel(ctx, boardId, ref);
    if (!ids.includes(label.id)) ids.push(label.id);
  }
  return ids;
}

function findProperty(properties: BoardProperty[], ref: string): BoardProperty | undefined {
  const needle = ref.trim();
  const lower = needle.toLowerCase();
  return (
    properties.find((property) => property.id === ref) ??
    properties.find((property) => property.name === needle) ??
    properties.find((property) => property.name.toLowerCase() === lower)
  );
}

/** Resolves a property by id or name on a board (or the unique match across boards). */
export async function resolveProperty(
  ctx: Ctx,
  boardId: string | undefined,
  ref: string,
): Promise<BoardProperty> {
  if (boardId) {
    const board = await requireBoard(ctx, boardId);
    const property = findProperty(await listProperties(ctx, board.id), ref);
    if (!property) {
      throw new ServiceError(
        "not_found",
        `properties: no property "${ref}" on this board; create it first with create_property`,
      );
    }
    return property;
  }
  const matches: BoardProperty[] = [];
  const boards = await listBoards(ctx, { includeArchived: true });
  for (const board of boards) {
    const property = findProperty(await listProperties(ctx, board.id), ref);
    if (property) matches.push(property);
  }
  const byId = matches.find((property) => property.id === ref);
  if (!byId && matches.length > 1) {
    throw new ServiceError("invalid", `property: "${ref}" exists on several boards; pass board`);
  }
  const picked = byId ?? matches[0];
  if (!picked) {
    throw new ServiceError("not_found", `Property not found: "${ref}"; create it first with create_property`);
  }
  return picked;
}
