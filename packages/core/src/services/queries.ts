import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, desc, eq, getTableColumns, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { type Ctx, snapshot } from "../ctx";
import { parseTaskIdentifier } from "../identifiers";
import { addDays, isDateString, zonedTimeToUtc } from "../time";
import { onActiveBoard } from "./boardAccess";
import { requireBoard, resolveBoardId } from "./boards";
import { type BoardProperty, type PropertyValue, parsePropertyFilterValue } from "./properties";
import { answeredQuestionSql, hasOpenQuestionSql, isHumanActor } from "./questions";
import { loadReadContext, type Task, type TaskCard, type TaskPriority, toTask, toTaskCard } from "./shared";
import { resolveBoardIdForKey } from "./taskIdentifiers";
import { resolveTaskId } from "./taskRows";
import { shownColumns } from "./util";

const A = schema.tasks;
const S = schema.boardStages;
const BP = schema.boardProperties;
const TPV = schema.taskPropertyValues;
const liveTask = isNull(A.deletedAt);

export type TaskQueryStatus = "open" | "done" | "all";

export type TaskFilters = {
  boardId?: string;
  stageId?: string;
  status?: TaskQueryStatus;
  priority?: TaskPriority | "none";
  /** One label id or several (a task matches any of them). */
  labelId?: string | string[];
  /** "me", "unassigned" or a user id, or several (a task matches any of them). */
  assigneeId?: string | string[];
  /** Inclusive YYYY-MM-DD bounds on the due day in the ctx time zone. */
  dueFrom?: string;
  dueTo?: string;
  /** True = has no due date, newest first; false = has one. */
  noDate?: boolean;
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

async function resolveQueryProperty(
  ctx: Ctx,
  boardId: string | undefined,
  ref: string,
  field: "property" | "sortByProperty" = "property",
): Promise<BoardProperty> {
  const [byId] = await ctx.ws.select(shownColumns(BP)).from(BP).where(eq(BP.id, ref)).limit(1);
  if (byId) {
    if (boardId && byId.boardId !== boardId) {
      throw new ServiceError("invalid", `${field}: that property is not on this board`);
    }
    return byId;
  }
  const lower = ref.trim().toLowerCase();
  const query = ctx.ws.select(shownColumns(BP)).from(BP);
  const matches = boardId
    ? await query.where(and(eq(BP.boardId, boardId), sql`lower(${BP.name}) = ${lower}`))
    : await query.where(sql`lower(${BP.name}) = ${lower}`);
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

async function propertyFilterWhere(ctx: Ctx, filters: TaskFilters): Promise<SQL | undefined> {
  if (!filters.property) {
    if (filters.propertyOp || filters.propertyValue !== undefined) {
      throw new ServiceError("invalid", "property: required for propertyOp/propertyValue");
    }
    return undefined;
  }
  const def = await resolveQueryProperty(ctx, filters.boardId, filters.property);
  const op = filters.propertyOp ?? "equals";
  const exists = sql`exists (select 1 from task_property_values tpv where tpv.workspace_id = ${A.workspaceId} and tpv.task_id = ${A.id} and tpv.property_id = ${def.id})`;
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
    return sql`exists (select 1 from task_property_values tpv where tpv.workspace_id = ${A.workspaceId} and tpv.task_id = ${A.id} and tpv.property_id = ${def.id} and exists (select 1 from jsonb_array_elements_text(tpv.value) as je(value) where je.value = ${String(stored)}))`;
  }
  return sql`exists (select 1 from task_property_values tpv where tpv.workspace_id = ${A.workspaceId} and tpv.task_id = ${A.id} and tpv.property_id = ${def.id} and tpv.value = ${JSON.stringify(stored)}::jsonb)`;
}

type PropertySort = { expr: SQL; propertyId: string };

async function propertySortExpr(ctx: Ctx, filters: TaskFilters): Promise<PropertySort | undefined> {
  if (!filters.sortByProperty) return undefined;
  const def = await resolveQueryProperty(ctx, filters.boardId, filters.sortByProperty, "sortByProperty");
  const options = JSON.stringify(def.options);
  if (def.type === "select") {
    return {
      propertyId: def.id,
      expr: sql`((select opt.value->>'name' from jsonb_array_elements(${options}::jsonb) as opt(value) where opt.value->>'id' = ${TPV.value} #>> '{}') collate "C")`,
    };
  }
  if (def.type === "multi_select") {
    return {
      propertyId: def.id,
      expr: sql`((select string_agg(opt.value->>'name', ', ' order by opt.ord) from jsonb_array_elements(${options}::jsonb) with ordinality as opt(value, ord) where opt.value->>'id' in (select jsonb_array_elements_text(${TPV.value}))) collate "C")`,
    };
  }
  if (def.type === "number") {
    return { propertyId: def.id, expr: sql`(${TPV.value} #>> '{}')::numeric` };
  }
  if (def.type === "checkbox") {
    return { propertyId: def.id, expr: sql`(${TPV.value} #>> '{}')::boolean` };
  }
  return { propertyId: def.id, expr: sql`(${TPV.value} #>> '{}') collate "C"` };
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

function assigneeIdsOf(value: string | string[]): string[] {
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

/** Filter clause for "me", "unassigned" or user ids; multiple values OR together. */
export function assigneeFilterSql(ctx: Ctx, value: string | string[] | undefined): SQL | undefined {
  if (value === undefined) return undefined;
  const parts: SQL[] = [];
  for (const item of assigneeIdsOf(value)) {
    if (item === "unassigned") parts.push(sql`${A.assigneeId} is null`);
    else if (item === "me") {
      if (ctx.userId) parts.push(sql`${A.assigneeId} = ${ctx.userId}`);
    } else parts.push(sql`${A.assigneeId} = ${item}`);
  }
  if (!parts.length) return sql`false`;
  return sql`(${sql.join(parts, sql` or `)})`;
}

/** Open live tasks per assignee, in one grouped query. */
export async function openTaskCountsByAssignee(ctx: Ctx): Promise<Map<string, number>> {
  const rows = await ctx.ws
    .select({ assigneeId: A.assigneeId, n: sql<number>`count(*)` })
    .from(A)
    .where(
      and(isNull(A.deletedAt), eq(A.status, "open"), isNotNull(A.assigneeId), onActiveBoard(ctx, A.boardId)),
    )
    .groupBy(A.assigneeId);
  const out = new Map<string, number>();
  for (const row of rows) {
    if (row.assigneeId) out.set(row.assigneeId, Number(row.n));
  }
  return out;
}

/** Builds the shared task-list WHERE clauses from filters; reused by listTasks and boardCards. */
export async function taskQueryWhere(ctx: Ctx, filters: TaskFilters): Promise<SQL[]> {
  const where: SQL[] = [liveTask];
  if (filters.boardId) where.push(eq(A.boardId, filters.boardId));
  else where.push(onActiveBoard(ctx, A.boardId));
  if (filters.stageId) where.push(eq(A.stageId, filters.stageId));
  const status = filters.status ?? "all";
  if (status !== "all") where.push(eq(A.status, status));
  if (filters.priority) where.push(eq(A.priority, filters.priority));
  const assigneeWhere = assigneeFilterSql(ctx, filters.assigneeId);
  if (assigneeWhere) where.push(assigneeWhere);
  const labelIds = labelIdsOf(filters.labelId);
  if (labelIds.length) {
    where.push(
      sql`exists (select 1 from task_labels tl where tl.workspace_id = ${A.workspaceId} and tl.task_id = ${A.id} and tl.label_id in (${sql.join(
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
      sql`((${A.dueDate} is not null and ${A.dueDate} >= ${filters.dueFrom}::date) or (${A.dueAt} is not null and ${A.dueAt} >= ${start}::timestamptz))`,
    );
  }
  if (filters.dueTo !== undefined) {
    if (!isDateString(filters.dueTo)) {
      throw new ServiceError("invalid", "dueTo: expected a date (YYYY-MM-DD)");
    }
    const end = zonedTimeToUtc(addDays(filters.dueTo, 1), "00:00", ctx.tz).toISOString();
    where.push(
      sql`((${A.dueDate} is not null and ${A.dueDate} <= ${filters.dueTo}::date) or (${A.dueAt} is not null and ${A.dueAt} < ${end}::timestamptz))`,
    );
  }
  if (filters.noDate !== undefined) {
    if (filters.noDate && (filters.dueFrom !== undefined || filters.dueTo !== undefined)) {
      throw new ServiceError("invalid", "noDate: cannot be combined with dueFrom or dueTo");
    }
    const noDateExpr = sql`(${A.dueDate} is null and ${A.dueAt} is null)`;
    where.push(filters.noDate ? noDateExpr : sql`not ${noDateExpr}`);
  }
  if (filters.parentTaskId !== undefined) {
    if (filters.parentTaskId === null) where.push(isNull(A.parentTaskId));
    else where.push(eq(A.parentTaskId, filters.parentTaskId));
  }
  const q = filters.q?.trim();
  if (q) {
    const escaped = q.replace(/[\\%_]/g, "\\$&");
    const like = `%${escaped}%`;
    const textMatch = sql`(coalesce(${A.title}, '') ilike ${like} escape '\\' or coalesce(${A.notes}, '') ilike ${like} escape '\\')`;
    const parsed = parseTaskIdentifier(q);
    const identifierBoardId = parsed ? await resolveBoardIdForKey(ctx, parsed.key) : null;
    if (parsed && identifierBoardId) {
      const identifierMatch = sql`(${A.boardId} = ${identifierBoardId} and ${A.number} = ${parsed.number})`;
      where.push(sql`(${textMatch} or ${identifierMatch})`);
    } else {
      where.push(textMatch);
    }
  }
  if (filters.waiting !== undefined) {
    const waitingExpr = sql`exists (select 1 from task_dependencies td join tasks dep on dep.workspace_id = td.workspace_id and dep.id = td.depends_on_id where td.workspace_id = ${A.workspaceId} and td.task_id = ${A.id} and dep.deleted_at is null and dep.status = 'open')`;
    where.push(filters.waiting ? waitingExpr : sql`not (${waitingExpr})`);
  }
  if (filters.needsYou !== undefined) {
    const recipient = isHumanActor(ctx.actor) && ctx.userId !== null ? ctx.userId : null;
    const questionExpr = hasOpenQuestionSql(ctx, A.id, recipient);
    where.push(filters.needsYou ? questionExpr : sql`not (${questionExpr})`);
  }
  if (filters.answered !== undefined) {
    const answeredExpr = answeredQuestionSql(ctx, A.id);
    where.push(filters.answered ? answeredExpr : sql`not (${answeredExpr})`);
  }
  const propertyWhere = await propertyFilterWhere(ctx, filters);
  if (propertyWhere) where.push(propertyWhere);
  return where;
}

/** Filtered task list with total count and offset paging. */
export async function listTasks(
  ctx: Ctx,
  filters: TaskFilters = {},
  opts: ListTasksOptions = {},
): Promise<TaskListResult> {
  return await snapshot(ctx, (ctx) => readTasks(ctx, filters, opts));
}

async function readTasks(ctx: Ctx, filters: TaskFilters, opts: ListTasksOptions): Promise<TaskListResult> {
  const resolvedFilters =
    filters.parentTaskId !== undefined && filters.parentTaskId !== null
      ? { ...filters, parentTaskId: await resolveTaskId(ctx, filters.parentTaskId) }
      : { ...filters };
  if (resolvedFilters.boardId) {
    resolvedFilters.boardId = (await resolveBoardId(ctx, resolvedFilters.boardId)) ?? resolvedFilters.boardId;
  }
  const where = await taskQueryWhere(ctx, resolvedFilters);
  const limit = Math.max(1, Math.floor(opts.limit ?? 50));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const sort = await propertySortExpr(ctx, resolvedFilters);
  const dueDaySort = sql`(coalesce(${A.dueDate}::text, to_char(${A.dueAt} at time zone ${ctx.tz}, 'YYYY-MM-DD')) collate "C")`;
  const dueHasTimeSort = sql`(${A.dueAt} is not null)`;
  const dueOrder = [
    sql`(${A.dueDate} is null and ${A.dueAt} is null)`,
    dueDaySort,
    dueHasTimeSort,
    sql`${A.dueAt} asc nulls last`,
  ];
  const usualOrder = resolvedFilters.noDate
    ? [desc(A.createdAt), sql`${A.id} collate "C" desc`]
    : [...dueOrder, asc(A.createdAt), sql`${A.id} collate "C" asc`];
  const order = sort
    ? [
        sql`${sort.expr} ${resolvedFilters.sortDir === "desc" ? sql`desc` : sql`asc`} nulls last`,
        ...usualOrder,
      ]
    : usualOrder;
  const selection = getTableColumns(A);
  const whereAll = and(...where);
  const rows = sort
    ? await ctx.ws
        .select(selection)
        .from(A)
        .leftJoin(TPV, and(eq(TPV.taskId, A.id), eq(TPV.propertyId, sort.propertyId)))
        .where(whereAll)
        .orderBy(...order)
        .limit(limit)
        .offset(offset)
    : await ctx.ws
        .select(selection)
        .from(A)
        .where(whereAll)
        .orderBy(...order)
        .limit(limit)
        .offset(offset);
  const rc = await loadReadContext(ctx, rows);
  const tasks = rows.map((row) => toTask(ctx, row, rc));
  const [count] = await ctx.ws
    .select({ n: sql<number>`count(*)` })
    .from(A)
    .where(and(...where));
  return { tasks, total: Number(count?.n ?? 0) };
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
  /** "me", "unassigned" or a user id, or several (a task matches any of them). */
  assigneeId?: string | string[];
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
export async function boardCards(
  ctx: Ctx,
  boardId: string,
  opts: BoardCardsOptions = {},
): Promise<BoardCards> {
  return await snapshot(ctx, (ctx) => readBoardCards(ctx, boardId, opts));
}

async function readBoardCards(ctx: Ctx, boardId: string, opts: BoardCardsOptions): Promise<BoardCards> {
  const board = await requireBoard(ctx, boardId);
  const resolvedBoardId = board.id;
  const stages = await ctx.ws
    .select()
    .from(S)
    .where(and(eq(S.boardId, resolvedBoardId), isNull(S.deletedAt)))
    .orderBy(asc(S.position), asc(S.createdAt));
  const where = await taskQueryWhere(ctx, {
    boardId: resolvedBoardId,
    status: opts.status,
    q: opts.q,
    priority: opts.priority,
    labelId: opts.labelId,
    assigneeId: opts.assigneeId,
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
  const sort = await propertySortExpr(ctx, {
    boardId: resolvedBoardId,
    sortByProperty: opts.sortByProperty,
    sortDir: opts.sortDir,
  });
  const order = sort
    ? [
        sql`${sort.expr} ${opts.sortDir === "desc" ? sql`desc` : sql`asc`} nulls last`,
        asc(A.position),
        asc(A.createdAt),
        sql`${A.id} collate "C" asc`,
      ]
    : [asc(A.position), asc(A.createdAt), sql`${A.id} collate "C" asc`];
  const selection = getTableColumns(A);
  const whereAll = and(...where);
  const rows = sort
    ? await ctx.ws
        .select(selection)
        .from(A)
        .leftJoin(TPV, and(eq(TPV.taskId, A.id), eq(TPV.propertyId, sort.propertyId)))
        .where(whereAll)
        .orderBy(...order)
    : await ctx.ws
        .select(selection)
        .from(A)
        .where(whereAll)
        .orderBy(...order);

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
  const rc = await loadReadContext(ctx, pageRows);
  const columns = definitions.map((def) => {
    const full = byStage.get(def.stageId) ?? [];
    const page = slice(full);
    const tasks = page.map((row) => toTaskCard(ctx, row, rc));
    return { ...def, count: full.length, tasks };
  });
  return { boardId: resolvedBoardId, columns };
}
