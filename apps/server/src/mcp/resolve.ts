import {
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

export function requireTask(ctx: Ctx, ref: string): Task {
  const task = getTask(ctx, ref);
  if (!task) throw new ServiceError("not_found", `Task not found: ${ref}`);
  return task;
}

/** Resolves a board id or key (case-insensitive). */
export function resolveBoard(ctx: Ctx, ref: string): Board {
  const id = resolveBoardId(ctx, ref);
  const board = id ? getBoard(ctx, id) : null;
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
export function resolveStage(ctx: Ctx, boardId: string | undefined, ref: string): BoardStage {
  const resolvedBoardId = boardId ? (resolveBoardId(ctx, boardId) ?? boardId) : undefined;
  const byId = getStage(ctx, ref);
  if (byId) {
    if (resolvedBoardId && byId.boardId !== resolvedBoardId) {
      throw new ServiceError("invalid", `stage: "${ref}" is not on that board`);
    }
    return byId;
  }
  if (resolvedBoardId) {
    const found = findStageByName(ctx, resolvedBoardId, ref);
    if (found) return found;
    const names = listStages(ctx, resolvedBoardId).map((stage) => stage.name);
    throw new ServiceError("not_found", `Stage not found: "${ref}". Valid stages: ${validNames(names)}`);
  }
  const matches: BoardStage[] = [];
  for (const board of listBoards(ctx)) {
    const found = findStageByName(ctx, board.id, ref);
    if (found) matches.push(found);
  }
  const only = matches[0];
  if (matches.length === 1 && only) return only;
  if (matches.length > 1) {
    throw new ServiceError("invalid", `stage: "${ref}" exists on several boards; pass board`);
  }
  const names = listBoards(ctx).flatMap((board) => listStages(ctx, board.id).map((stage) => stage.name));
  throw new ServiceError("not_found", `Stage not found: "${ref}". Valid stages: ${validNames(names)}`);
}

function findLabel(labels: Label[], ref: string): Label | undefined {
  const lower = ref.trim().toLowerCase();
  return (
    labels.find((label) => label.id === ref) ?? labels.find((label) => label.name.toLowerCase() === lower)
  );
}

/** Resolves one label by id or name on a board (or the unique match across boards). */
export function resolveLabel(ctx: Ctx, boardId: string | undefined, ref: string): Label {
  if (boardId) {
    const board = requireBoard(ctx, boardId);
    const label = findLabel(listLabels(ctx, board.id), ref);
    if (!label) {
      const names = listLabels(ctx, board.id).map((label) => label.name);
      throw new ServiceError(
        "not_found",
        `labels: no label "${ref}" on this board; create it first with create_label. Valid labels: ${validNames(names)}`,
      );
    }
    return label;
  }
  const matches: Label[] = [];
  for (const board of listBoards(ctx, { includeArchived: true })) {
    const label = findLabel(listLabels(ctx, board.id), ref);
    if (label) matches.push(label);
  }
  const byId = matches.find((label) => label.id === ref);
  if (!byId && matches.length > 1) {
    throw new ServiceError("invalid", `label: "${ref}" exists on several boards; pass board`);
  }
  const picked = byId ?? matches[0];
  if (!picked) {
    const names = listBoards(ctx, { includeArchived: true }).flatMap((board) =>
      listLabels(ctx, board.id).map((label) => label.name),
    );
    throw new ServiceError(
      "not_found",
      `Label not found: "${ref}"; create it first with create_label. Valid labels: ${validNames(names)}`,
    );
  }
  return picked;
}

/** Resolves label ids or names on one board (or the unique match across boards) to label ids. */
export function resolveLabelIds(ctx: Ctx, boardId: string | undefined, refs: string[]): string[] {
  const ids: string[] = [];
  for (const ref of refs) {
    const label = resolveLabel(ctx, boardId, ref);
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
export function resolveProperty(ctx: Ctx, boardId: string | undefined, ref: string): BoardProperty {
  if (boardId) {
    const board = requireBoard(ctx, boardId);
    const property = findProperty(listProperties(ctx, board.id), ref);
    if (!property) {
      throw new ServiceError(
        "not_found",
        `properties: no property "${ref}" on this board; create it first with create_property`,
      );
    }
    return property;
  }
  const matches: BoardProperty[] = [];
  for (const board of listBoards(ctx, { includeArchived: true })) {
    const property = findProperty(listProperties(ctx, board.id), ref);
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
