import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { parseTaskIdentifier } from "../identifiers";
import { addDays, isDateString, zonedTimeToUtc } from "../time";
import { requireBoard, resolveBoardId } from "./boards";
import { type BoardProperty, type PropertyValue, parsePropertyFilterValue } from "./properties";
import { answeredQuestionSql, hasOpenQuestionSql } from "./questions";
import { loadReadContext, type Task, type TaskCard, type TaskPriority, toTask, toTaskCard } from "./shared";
import { resolveBoardIdForKey } from "./taskIdentifiers";
import { resolveTaskId } from "./taskRows";

const A = schema.tasks;
const S = schema.boardStages;
const BP = schema.boardProperties;
const liveTask = isNull(A.deletedAt);

export type TaskQueryStatus = "open" | "done" | "all";

export type TaskFilters = {
  boardId?: string;
  stageId?: string;
  status?: TaskQueryStatus;
  priority?: TaskPriority | "none";
  /** One label id or several (a task matches any of them). */
  labelId?: string | string[];
  /** Inclusive YYYY-MM-DD bounds on the due day in the ctx time zone. */
  dueFrom?: string;
  dueTo?: string;
  /** Undefined means any task; null means top-level tasks only. */
  parentTaskId?: string | null;
  /** Free text over title and notes; % and _ are literal. */
  q?: string;
  /** Property id or exact name to filter by; propertyOp defaults to equals. */
  property?: string;
  propertyOp?: "equals" | "is_empty" | "is_not_empty";
  /** Query-string value for the equals filter, parsed using the property's type. */
  propertyValue?: string;
  /** Property id or exact name to sort by; empty values sort last. */
  sortByProperty?: string;
  sortDir?: "asc" | "desc";
  /** True = has open dependencies; false = has none. */
  waiting?: boolean;
  /** True = has an open question comment; false = has none. */
  needsYou?: boolean;
  /** True = this actor asked a question, the owner replied and the actor has not commented since. */
  answered?: boolean;
};

function resolveQueryProperty(
  ctx: Ctx,
  boardId: string | undefined,
  ref: string,
  field: "property" | "sortByProperty" = "property",
): BoardProperty {
  const byId = ctx.db.select().from(BP).where(eq(BP.id, ref)).get();
  if (byId) {
    if (boardId && byId.boardId !== boardId) {
      throw new ServiceError("invalid", `${field}: that property is not on this board`);
    }
    return byId;
  }
  const lower = ref.trim().toLowerCase();
  const query = ctx.db.select().from(BP);
  const matches = boardId
    ? query.where(and(eq(BP.boardId, boardId), sql`lower(${BP.name}) = ${lower}`)).all()
    : query.where(sql`lower(${BP.name}) = ${lower}`).all();
  const only = matches[0];
  if (!only) {
    throw new ServiceError(
      "invalid",
      `${field}: there is no property "${ref}"${boardId ? " on this board" : ""}`,
    );
  }
  if (matches.length > 1) {
    throw new ServiceError("invalid", `${field}: "${ref}" exists on several boards; pass boardId`);
  }
  return only;
}

function propertyFilterWhere(ctx: Ctx, filters: TaskFilters): SQL | undefined {
  if (!filters.property) {
    if (filters.propertyOp || filters.propertyValue !== undefined) {
      throw new ServiceError("invalid", "property: required for propertyOp/propertyValue");
    }
    return undefined;
  }
  const def = resolveQueryProperty(ctx, filters.boardId, filters.property);
  const op = filters.propertyOp ?? "equals";
  const exists = sql`exists (select 1 from task_property_values tpv where tpv.task_id = ${A.id} and tpv.property_id = ${def.id})`;
  if (op === "is_empty") return sql`not ${exists}`;
  if (op === "is_not_empty") return exists;
  if (filters.propertyValue === undefined) {
    throw new ServiceError("invalid", "propertyValue: required when propertyOp is equals");
  }
  let stored: PropertyValue;
  try {
    stored = parsePropertyFilterValue(def, filters.propertyValue);
  } catch (err) {
    if (err instanceof ServiceError && err.code === "invalid") {
      throw new ServiceError("invalid", `propertyValue: ${err.message}`);
    }
    throw err;
  }
  if (def.type === "multi_select") {
    return sql`exists (select 1 from task_property_values tpv, json_each(tpv.value) je where tpv.task_id = ${A.id} and tpv.property_id = ${def.id} and je.value = ${stored})`;
  }
  const param = typeof stored === "boolean" ? (stored ? 1 : 0) : stored;
  return sql`exists (select 1 from task_property_values tpv where tpv.task_id = ${A.id} and tpv.property_id = ${def.id} and json_extract(tpv.value, '$') = ${param})`;
}

function propertySortExpr(ctx: Ctx, filters: TaskFilters): SQL | undefined {
  if (!filters.sortByProperty) return undefined;
  const def = resolveQueryProperty(ctx, filters.boardId, filters.sortByProperty, "sortByProperty");
  if (def.type === "select") {
    return sql`(select (select json_extract(opt.value, '$.name') from json_each(bp.options) opt where json_extract(opt.value, '$.id') = json_extract(tpv.value, '$')) from task_property_values tpv join board_properties bp on bp.id = tpv.property_id where tpv.task_id = ${A.id} and tpv.property_id = ${def.id})`;
  }
  if (def.type === "multi_select") {
    return sql`(select (select group_concat(json_extract(opt.value, '$.name'), ', ') from json_each(bp.options) opt where json_extract(opt.value, '$.id') in (select value from json_each(tpv.value))) from task_property_values tpv join board_properties bp on bp.id = tpv.property_id where tpv.task_id = ${A.id} and tpv.property_id = ${def.id})`;
  }
  return sql`(select json_extract(tpv.value, '$') from task_property_values tpv where tpv.task_id = ${A.id} and tpv.property_id = ${def.id})`;
}

export type ListTasksOptions = { limit?: number; offset?: number };
export type TaskListResult = { tasks: Task[]; total: number };

function labelIdsOf(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  const values = Array.isArray(value) ? value : [value];
  return [
    ...new Set(
      values
        .flatMap((item) => item.split(","))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

/** Builds the shared task-list WHERE clauses from filters; reused by listTasks and boardCards. */
export function taskQueryWhere(ctx: Ctx, filters: TaskFilters): SQL[] {
  const where: SQL[] = [liveTask];
  if (filters.boardId) where.push(eq(A.boardId, filters.boardId));
  else
    where.push(
      sql`not exists (select 1 from boards b where b.id = ${A.boardId} and b.archived_at is not null)`,
    );
  if (filters.stageId) where.push(eq(A.stageId, filters.stageId));
  const status = filters.status ?? "all";
  if (status !== "all") where.push(eq(A.status, status));
  if (filters.priority) where.push(eq(A.priority, filters.priority));
  const labelIds = labelIdsOf(filters.labelId);
  if (labelIds.length) {
    where.push(
      sql`exists (select 1 from task_labels tl where tl.task_id = ${A.id} and tl.label_id in (${sql.join(
        labelIds.map((id) => sql`${id}`),
        sql`, `,
      )}))`,
    );
  }
  if (filters.dueFrom !== undefined) {
    if (!isDateString(filters.dueFrom)) {
      throw new ServiceError("invalid", "dueFrom: expected a date (YYYY-MM-DD)");
    }
    const start = zonedTimeToUtc(filters.dueFrom, "00:00", ctx.tz).toISOString();
    where.push(
      sql`(${A.dueAt} is not null and ((length(${A.dueAt}) = 10 and ${A.dueAt} >= ${filters.dueFrom}) or (length(${A.dueAt}) > 10 and ${A.dueAt} >= ${start})))`,
    );
  }
  if (filters.dueTo !== undefined) {
    if (!isDateString(filters.dueTo)) {
      throw new ServiceError("invalid", "dueTo: expected a date (YYYY-MM-DD)");
    }
    const end = zonedTimeToUtc(addDays(filters.dueTo, 1), "00:00", ctx.tz).toISOString();
    where.push(
      sql`(${A.dueAt} is not null and ((length(${A.dueAt}) = 10 and ${A.dueAt} <= ${filters.dueTo}) or (length(${A.dueAt}) > 10 and ${A.dueAt} < ${end})))`,
    );
  }
  if (filters.parentTaskId !== undefined) {
    if (filters.parentTaskId === null) where.push(isNull(A.parentTaskId));
    else where.push(eq(A.parentTaskId, filters.parentTaskId));
  }
  const q = filters.q?.trim();
  if (q) {
    const escaped = q.replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    const textMatch = sql`(coalesce(${A.title}, '') like ${like} escape '\\' or coalesce(${A.notes}, '') like ${like} escape '\\')`;
    const parsed = parseTaskIdentifier(q);
    const identifierBoardId = parsed ? resolveBoardIdForKey(ctx, parsed.key) : null;
    if (parsed && identifierBoardId) {
      const identifierMatch = sql`(${A.boardId} = ${identifierBoardId} and ${A.number} = ${parsed.number})`;
      where.push(sql`(${textMatch} or ${identifierMatch})`);
    } else {
      where.push(textMatch);
    }
  }
  if (filters.waiting !== undefined) {
    const waitingExpr = sql`exists (select 1 from task_dependencies td join tasks dep on dep.id = td.depends_on_id where td.task_id = ${A.id} and dep.deleted_at is null and dep.status = 'open')`;
    where.push(filters.waiting ? waitingExpr : sql`not (${waitingExpr})`);
  }
  if (filters.needsYou !== undefined) {
    const questionExpr = hasOpenQuestionSql(A.id);
    where.push(filters.needsYou ? questionExpr : sql`not (${questionExpr})`);
  }
  if (filters.answered !== undefined) {
    const answeredExpr = answeredQuestionSql(A.id, ctx.actor);
    where.push(filters.answered ? answeredExpr : sql`not (${answeredExpr})`);
  }
  const propertyWhere = propertyFilterWhere(ctx, filters);
  if (propertyWhere) where.push(propertyWhere);
  return where;
}

/** Filtered task list with total count and offset paging. */
export function listTasks(ctx: Ctx, filters: TaskFilters = {}, opts: ListTasksOptions = {}): TaskListResult {
  const resolvedFilters =
    filters.parentTaskId !== undefined && filters.parentTaskId !== null
      ? { ...filters, parentTaskId: resolveTaskId(ctx, filters.parentTaskId) }
      : { ...filters };
  if (resolvedFilters.boardId) {
    resolvedFilters.boardId = resolveBoardId(ctx, resolvedFilters.boardId) ?? resolvedFilters.boardId;
  }
  const where = taskQueryWhere(ctx, resolvedFilters);
  const limit = Math.max(1, Math.floor(opts.limit ?? 50));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const sortExpr = propertySortExpr(ctx, resolvedFilters);
  const order = sortExpr
    ? [
        sql`${sortExpr} is null`,
        resolvedFilters.sortDir === "desc" ? desc(sortExpr) : asc(sortExpr),
        sql`${A.dueAt} is null`,
        asc(A.dueAt),
        asc(A.createdAt),
        asc(A.id),
      ]
    : [sql`${A.dueAt} is null`, asc(A.dueAt), asc(A.createdAt), asc(A.id)];
  const rows = ctx.db
    .select()
    .from(A)
    .where(and(...where))
    .orderBy(...order)
    .limit(limit)
    .offset(offset)
    .all();
  const rc = loadReadContext(ctx, rows);
  const tasks = rows.map((row) => toTask(ctx, row, rc));
  const total =
    ctx.db
      .select({ n: sql<number>`count(*)` })
      .from(A)
      .where(and(...where))
      .get()?.n ?? 0;
  return { tasks, total: Number(total) };
}

export type BoardCardColumn = {
  stageId: string | null;
  name: string | null;
  color: string | null;
  position: number;
  count: number;
  tasks: TaskCard[];
};

export type BoardCards = { boardId: string; columns: BoardCardColumn[] };

export type BoardCardsOptions = {
  status?: TaskQueryStatus;
  includeSubtasks?: boolean;
  /** Per-column page size; omitted returns every card in the column. */
  limit?: number;
  offset?: number;
  q?: string;
  priority?: TaskPriority | "none";
  /** One label id or several (a task matches any of them). */
  labelId?: string | string[];
  dueFrom?: string;
  dueTo?: string;
  property?: string;
  propertyOp?: "equals" | "is_empty" | "is_not_empty";
  propertyValue?: string;
  sortByProperty?: string;
  sortDir?: "asc" | "desc";
  /** True = has open dependencies; false = has none. */
  waiting?: boolean;
  /** True = has an open question comment; false = has none. */
  needsYou?: boolean;
  /** True = this actor asked a question, the owner replied and the actor has not commented since. */
  answered?: boolean;
};

/** Tasks of a board grouped by stage column in position order, with counts per stage. */
export function boardCards(ctx: Ctx, boardId: string, opts: BoardCardsOptions = {}): BoardCards {
  const board = requireBoard(ctx, boardId);
  const resolvedBoardId = board.id;
  const stages = ctx.db
    .select()
    .from(S)
    .where(and(eq(S.boardId, resolvedBoardId), isNull(S.deletedAt)))
    .orderBy(asc(S.position), asc(S.createdAt))
    .all();
  const where = taskQueryWhere(ctx, {
    boardId: resolvedBoardId,
    status: opts.status,
    q: opts.q,
    priority: opts.priority,
    labelId: opts.labelId,
    dueFrom: opts.dueFrom,
    dueTo: opts.dueTo,
    property: opts.property,
    propertyOp: opts.propertyOp,
    propertyValue: opts.propertyValue,
    waiting: opts.waiting,
    needsYou: opts.needsYou,
    answered: opts.answered,
    parentTaskId: opts.includeSubtasks ? undefined : null,
  });
  const sortExpr = propertySortExpr(ctx, {
    boardId: resolvedBoardId,
    sortByProperty: opts.sortByProperty,
    sortDir: opts.sortDir,
  });
  const order = sortExpr
    ? [
        sql`${sortExpr} is null`,
        opts.sortDir === "desc" ? desc(sortExpr) : asc(sortExpr),
        asc(A.position),
        asc(A.createdAt),
        asc(A.id),
      ]
    : [asc(A.position), asc(A.createdAt), asc(A.id)];
  const rows = ctx.db
    .select()
    .from(A)
    .where(and(...where))
    .orderBy(...order)
    .all();

  const byStage = new Map<string | null, (typeof rows)[number][]>();
  for (const row of rows) {
    const list = byStage.get(row.stageId);
    if (list) list.push(row);
    else byStage.set(row.stageId, [row]);
  }

  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = opts.limit === undefined ? undefined : Math.max(1, Math.floor(opts.limit));
  const slice = (list: (typeof rows)[number][]) =>
    limit === undefined ? list.slice(offset) : list.slice(offset, offset + limit);

  const definitions: {
    stageId: string | null;
    name: string | null;
    color: string | null;
    position: number;
  }[] = stages.map((stage) => ({
    stageId: stage.id,
    name: stage.name,
    color: stage.color,
    position: stage.position,
  }));
  if (byStage.has(null)) {
    definitions.push({
      stageId: null,
      name: null,
      color: null,
      position: stages.length * 1000 + 1000,
    });
  }

  const pageRows = definitions.flatMap((def) => slice(byStage.get(def.stageId) ?? []));
  const rc = loadReadContext(ctx, pageRows);
  const columns = definitions.map((def) => {
    const full = byStage.get(def.stageId) ?? [];
    const page = slice(full);
    const tasks = page.map((row) => toTaskCard(ctx, row, rc));
    return { ...def, count: full.length, tasks };
  });
  return { boardId: resolvedBoardId, columns };
}
