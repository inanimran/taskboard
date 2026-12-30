import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  BOARD_PROPERTIES_MAX,
  PROPERTY_NAME_MAX,
  PROPERTY_OPTIONS_MAX,
  PROPERTY_TEXT_MAX,
  type PropertyType,
} from "../constants";
import { type Ctx, emitChange, tx } from "../ctx";
import { isDateString } from "../time";
import type { NewRow } from "../workspaceDb";
import { logActivities, logActivity } from "./activity";
import { onReadableBoard } from "./boardAccess";
import { requireBoard } from "./boards";
import { type BoardLock, lockBoard, lockBoards } from "./locks";
import { diff } from "./shared";
import { chunks, insertMany, shownColumns } from "./util";

export type PropertyOption = { id: string; name: string; color: string | null };
export type BoardProperty = Omit<typeof schema.boardProperties.$inferSelect, "workspaceId">;
export type PropertyValue = string | number | boolean | string[];
export type PropertyChangeMap = Record<string, { from: unknown; to: unknown }>;
export type PropertyOptionInput = { id?: string; name: string; color?: string | null };

/** Defines an own enumerable property so names like "__proto__" do not touch the prototype. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

export type NewPropertyInput = {
  name: string;
  type: PropertyType;
  options?: PropertyOptionInput[];
  showInList?: boolean;
};

export type PropertyPatch = {
  name?: string;
  options?: PropertyOptionInput[];
  showInList?: boolean;
  position?: number;
};

const P = schema.boardProperties;
const V = schema.taskPropertyValues;
const A = schema.tasks;

export async function getProperty(ctx: Ctx, id: string): Promise<BoardProperty | null> {
  const [row] = await ctx.ws.select(shownColumns(P)).from(P).where(eq(P.id, id)).limit(1);
  return row ?? null;
}

export async function requireProperty(ctx: Ctx, id: string): Promise<BoardProperty> {
  const property = await getProperty(ctx, id);
  if (!property) throw new ServiceError("not_found", "Property not found");
  return property;
}

/** Locks a property's board and returns the property as it is now. */
async function lockProperty(ctx: Ctx, id: string, lock: BoardLock): Promise<BoardProperty> {
  await lockBoards(ctx, [(await requireProperty(ctx, id)).boardId], lock);
  return await requireProperty(ctx, id);
}

export async function listProperties(ctx: Ctx, idOrKey: string): Promise<BoardProperty[]> {
  const board = await requireBoard(ctx, idOrKey);
  return await ctx.ws
    .select(shownColumns(P))
    .from(P)
    .where(eq(P.boardId, board.id))
    .orderBy(asc(P.position), sql`${P.name} collate "C" asc`, sql`${P.id} collate "C" asc`);
}

/** The property definitions of several boards by board id, in one query; every board gets a list. */
export async function propertiesOf(
  ctx: Ctx,
  boardIds: readonly string[],
): Promise<Map<string, BoardProperty[]>> {
  const out = new Map<string, BoardProperty[]>(boardIds.map((id) => [id, []]));
  if (!out.size) return out;
  const rows = await ctx.ws
    .select(shownColumns(P))
    .from(P)
    .where(and(inArray(P.boardId, [...out.keys()]), onReadableBoard(ctx, P.boardId)))
    .orderBy(asc(P.position), sql`${P.name} collate "C" asc`, sql`${P.id} collate "C" asc`);
  for (const row of rows) out.get(row.boardId)?.push(row);
  return out;
}

function cleanPropertyName(name: string | null | undefined): string {
  const text = name?.trim() ?? "";
  if (!text) throw new ServiceError("invalid", "Property name is required");
  if (text.length > PROPERTY_NAME_MAX) {
    throw new ServiceError("invalid", `Property name: at most ${PROPERTY_NAME_MAX} characters`);
  }
  return text;
}

function isSelectType(type: string): type is "select" | "multi_select" {
  return type === "select" || type === "multi_select";
}

function normalizeOptions(
  type: string,
  rawOptions: PropertyOptionInput[] | undefined,
  existing: PropertyOption[] = [],
): PropertyOption[] {
  if (!isSelectType(type)) {
    if (rawOptions?.length) {
      throw new ServiceError("invalid", `Property type ${type} has no options`);
    }
    return [];
  }
  const wanted: PropertyOptionInput[] = rawOptions ?? [];
  if (wanted.length > PROPERTY_OPTIONS_MAX) {
    throw new ServiceError("invalid", `Property options: at most ${PROPERTY_OPTIONS_MAX}`);
  }
  const existingIds = new Set(existing.map((option) => option.id));
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const out: PropertyOption[] = [];
  for (const raw of wanted) {
    const name = raw.name.trim();
    if (!name) throw new ServiceError("invalid", "Option name is required");
    if (name.length > 100) throw new ServiceError("invalid", "Option name: at most 100 characters");
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      throw new ServiceError("conflict", `option: "${name}" is listed more than once`);
    }
    seenNames.add(key);
    let id: string;
    if (raw.id !== undefined) {
      id = raw.id;
      if (existing.length && !existingIds.has(id)) {
        throw new ServiceError("invalid", `options: unknown option id ${id}`);
      }
    } else {
      const sameName = existing.find((option) => option.name.toLowerCase() === key);
      id = sameName?.id ?? randomUUID();
    }
    if (seenIds.has(id)) throw new ServiceError("conflict", `option id ${id} is listed more than once`);
    seenIds.add(id);
    const color = raw.color?.trim() || null;
    if (color && color.length > 32) {
      throw new ServiceError("invalid", "Option color: at most 32 characters");
    }
    out.push({ id, name, color });
  }
  return out;
}

function resolveOption(def: Pick<BoardProperty, "name" | "options">, ref: string): PropertyOption | null {
  const needle = ref.trim();
  const lower = needle.toLowerCase();
  return (
    def.options.find((option) => option.id === ref) ??
    def.options.find((option) => option.name === needle) ??
    def.options.find((option) => option.name.toLowerCase() === lower) ??
    null
  );
}

/** Validates and normalizes one input value for a property; null removes the value. */
export function normalizePropertyValue(
  def: Pick<BoardProperty, "name" | "type" | "options">,
  raw: unknown,
): PropertyValue | null {
  if (raw === null || raw === undefined) return null;
  if (raw === "") return null;
  const label = `Property "${def.name}"`;
  switch (def.type) {
    case "text": {
      if (typeof raw !== "string") throw new ServiceError("invalid", `${label}: expected text`);
      const value = raw.trim();
      if (!value) return null;
      if (value.length > PROPERTY_TEXT_MAX) {
        throw new ServiceError("invalid", `${label}: text at most ${PROPERTY_TEXT_MAX} characters`);
      }
      return value;
    }
    case "number": {
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        throw new ServiceError("invalid", `${label}: expected a finite number`);
      }
      return raw;
    }
    case "checkbox": {
      if (typeof raw !== "boolean") {
        throw new ServiceError("invalid", `${label}: expected true or false`);
      }
      return raw;
    }
    case "date": {
      if (typeof raw !== "string" || !isDateString(raw.trim())) {
        throw new ServiceError("invalid", `${label}: expected a date (YYYY-MM-DD)`);
      }
      return raw.trim();
    }
    case "url": {
      if (typeof raw !== "string") throw new ServiceError("invalid", `${label}: expected a URL`);
      const value = raw.trim();
      if (!value) return null;
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new ServiceError("invalid", `${label}: expected an http or https URL`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new ServiceError("invalid", `${label}: expected an http or https URL`);
      }
      return value;
    }
    case "select": {
      if (typeof raw !== "string") {
        throw new ServiceError("invalid", `${label}: expected an option id or name`);
      }
      if (!raw.trim()) return null;
      const option = resolveOption(def, raw);
      if (!option) throw new ServiceError("invalid", `${label}: unknown option "${raw}"`);
      return option.id;
    }
    case "multi_select": {
      if (!Array.isArray(raw)) {
        throw new ServiceError("invalid", `${label}: expected a list of option ids or names`);
      }
      if (raw.length === 0) return null;
      const ids: string[] = [];
      for (const item of raw) {
        if (typeof item !== "string") {
          throw new ServiceError("invalid", `${label}: expected option ids or names`);
        }
        const option = resolveOption(def, item);
        if (!option) throw new ServiceError("invalid", `${label}: unknown option "${item}"`);
        if (!ids.includes(option.id)) ids.push(option.id);
      }
      return ids.length ? ids : null;
    }
    default:
      return null;
  }
}

/** Parses a query-string filter value into the stored representation for equality. */
export function parsePropertyFilterValue(
  def: Pick<BoardProperty, "name" | "type" | "options">,
  raw: string,
): PropertyValue {
  let candidate: unknown = raw;
  if (def.type === "number") candidate = Number(raw);
  else if (def.type === "checkbox") {
    if (raw === "true" || raw === "1") candidate = true;
    else if (raw === "false" || raw === "0") candidate = false;
    else throw new ServiceError("invalid", `Property "${def.name}": expected true or false`);
  } else if (def.type === "multi_select") {
    candidate = [raw];
  }
  const value = normalizePropertyValue(def, candidate);
  if (value === null) throw new ServiceError("invalid", `Property "${def.name}": value is required`);
  if (def.type === "multi_select") return Array.isArray(value) ? (value[0] as string) : value;
  return value;
}

export function readablePropertyValue(def: Pick<BoardProperty, "options">, raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  const nameOf = (id: unknown) => {
    if (typeof id !== "string") return id;
    return def.options.find((option) => option.id === id)?.name ?? id;
  };
  if (Array.isArray(raw)) return raw.map(nameOf);
  if (typeof raw === "string") {
    const option = def.options.find((item) => item.id === raw);
    if (option) return option.name;
  }
  return raw;
}

async function valuesOfTask(ctx: Ctx, taskId: string): Promise<Record<string, PropertyValue>> {
  const out: Record<string, PropertyValue> = {};
  const rows = await ctx.ws
    .select()
    .from(V)
    .where(eq(V.taskId, taskId))
    .orderBy(sql`${V.propertyId} collate "C" asc`);
  for (const row of rows) out[row.propertyId] = row.value as PropertyValue;
  return out;
}

export async function taskPropertyValuesRaw(
  ctx: Ctx,
  taskId: string,
): Promise<Record<string, PropertyValue>> {
  return await valuesOfTask(ctx, taskId);
}

export async function replaceTaskPropertyValues(
  ctx: Ctx,
  taskId: string,
  values: Record<string, unknown>,
): Promise<void> {
  await ctx.ws.delete(V).where(eq(V.taskId, taskId));
  const rows: NewRow<typeof V>[] = [];
  for (const propertyId of Object.keys(values).sort()) {
    const value = values[propertyId];
    if (value === null || value === undefined) continue;
    rows.push({ taskId, propertyId, value });
  }
  await insertMany(ctx, V, rows);
}

export async function copyTaskPropertyValues(ctx: Ctx, fromTaskId: string, toTaskId: string): Promise<void> {
  const values = await valuesOfTask(ctx, fromTaskId);
  const rows = Object.keys(values)
    .sort()
    .map((propertyId) => ({ taskId: toTaskId, propertyId, value: values[propertyId] }));
  await insertMany(ctx, V, rows);
}

/**
 * Applies a partial property map to a task, validating each value against its definition.
 * Returns readable changes keyed by property name; only the keys present in `input` are touched.
 */
export async function applyTaskProperties(
  ctx: Ctx,
  boardId: string,
  taskId: string,
  input: Record<string, unknown> | undefined,
): Promise<{ changed: boolean; changes: PropertyChangeMap }> {
  const changes: PropertyChangeMap = {};
  if (input === undefined) return { changed: false, changes };
  const defs = await listProperties(ctx, boardId);
  const current = await valuesOfTask(ctx, taskId);
  const next: Record<string, PropertyValue> = { ...current };
  const seenDefs = new Set<string>();
  for (const [key, raw] of Object.entries(input)) {
    const def = defs.find((item) => item.id === key) ?? defs.find((item) => item.name === key);
    if (!def) throw new ServiceError("invalid", `properties: unknown property "${key}" on this board`);
    if (seenDefs.has(def.id)) {
      throw new ServiceError("invalid", `properties: "${def.name}" is given more than once`);
    }
    seenDefs.add(def.id);
    const value = normalizePropertyValue(def, raw);
    const before = current[def.id];
    if (value === null) {
      if (before !== undefined) {
        delete next[def.id];
        setOwn(changes, def.name, { from: readablePropertyValue(def, before), to: null });
      }
    } else if (JSON.stringify(before ?? null) !== JSON.stringify(value)) {
      next[def.id] = value;
      setOwn(changes, def.name, {
        from: readablePropertyValue(def, before ?? null),
        to: readablePropertyValue(def, value),
      });
    }
  }
  if (Object.keys(changes).length) await replaceTaskPropertyValues(ctx, taskId, next);
  return { changed: Object.keys(changes).length > 0, changes };
}

/** Readable old/new changes between two raw property maps, resolving definitions by id. */
export async function describeTaskPropertyChanges(
  ctx: Ctx,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Promise<PropertyChangeMap> {
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (!ids.length) return {};
  const defs = new Map(
    (await ctx.ws.select(shownColumns(P)).from(P).where(inArray(P.id, ids))).map((def) => [def.id, def]),
  );
  return propertyChangesOf(defs, before, after);
}

/** The same with the definitions at hand; an id without one is left out. */
export function propertyChangesOf(
  defs: ReadonlyMap<string, BoardProperty>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): PropertyChangeMap {
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changes: PropertyChangeMap = {};
  const names = new Set<string>();
  for (const id of ids) {
    const def = defs.get(id);
    if (!def) continue;
    names.add(def.name);
  }
  for (const name of names) {
    const idBefore = ids.find((id) => defs.get(id)?.name === name && id in before);
    const idAfter = ids.find((id) => defs.get(id)?.name === name && id in after);
    const defBefore = idBefore ? defs.get(idBefore) : undefined;
    const defAfter = idAfter ? defs.get(idAfter) : undefined;
    const from = defBefore && idBefore ? readablePropertyValue(defBefore, before[idBefore] ?? null) : null;
    const to = defAfter && idAfter ? readablePropertyValue(defAfter, after[idAfter] ?? null) : null;
    if (JSON.stringify(from) !== JSON.stringify(to)) setOwn(changes, name, { from, to });
  }
  return changes;
}

/**
 * Rewrites a moved task's values for the target board: keeps a value when a property with the
 * same name and type exists (matching select options by name), drops the rest.
 */
export async function migrateTaskPropertyValues(
  ctx: Ctx,
  taskIds: string[],
  targetBoardId: string,
): Promise<Map<string, PropertyChangeMap>> {
  const out = new Map<string, PropertyChangeMap>();
  if (!taskIds.length) return out;
  const targetDefs = await ctx.ws
    .select(shownColumns(P))
    .from(P)
    .where(eq(P.boardId, targetBoardId))
    .orderBy(asc(P.position), sql`${P.name} collate "C" asc`, sql`${P.id} collate "C" asc`);
  const targetByName = new Map(targetDefs.map((def) => [def.name.toLowerCase(), def]));
  const oldRows = await ctx.ws
    .select({
      taskId: V.taskId,
      propertyId: V.propertyId,
      value: V.value,
      def: P,
    })
    .from(V)
    .innerJoin(P, eq(P.id, V.propertyId))
    .where(inArray(V.taskId, taskIds));
  const byTask = new Map<string, typeof oldRows>();
  for (const row of oldRows) {
    const list = byTask.get(row.taskId);
    if (list) list.push(row);
    else byTask.set(row.taskId, [row]);
  }
  for (const taskId of taskIds) {
    const rows = byTask.get(taskId) ?? [];
    if (!rows.length) continue;
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const next: Record<string, PropertyValue> = {};
    const changes: PropertyChangeMap = {};
    for (const row of rows) {
      before[row.propertyId] = row.value;
      const oldDef = row.def;
      const target = targetByName.get(oldDef.name.toLowerCase());
      let nextValue: PropertyValue | null = null;
      if (target && target.type === oldDef.type) {
        if (oldDef.type === "select") {
          const oldOption = oldDef.options.find((option) => option.id === row.value);
          const targetOption = oldOption
            ? target.options.find((option) => option.name.toLowerCase() === oldOption.name.toLowerCase())
            : undefined;
          nextValue = targetOption?.id ?? null;
        } else if (oldDef.type === "multi_select" && Array.isArray(row.value)) {
          const ids: string[] = [];
          for (const oldId of row.value) {
            const oldOption = oldDef.options.find((option) => option.id === oldId);
            const targetOption = oldOption
              ? target.options.find((option) => option.name.toLowerCase() === oldOption.name.toLowerCase())
              : undefined;
            if (targetOption && !ids.includes(targetOption.id)) ids.push(targetOption.id);
          }
          nextValue = ids.length ? ids : null;
        } else {
          nextValue = row.value as PropertyValue;
        }
        if (nextValue !== null) {
          next[target.id] = nextValue;
          after[target.id] = nextValue;
        }
      }
      const fromReadable = readablePropertyValue(oldDef, row.value);
      const toReadable = nextValue === null || !target ? null : readablePropertyValue(target, nextValue);
      if (JSON.stringify(fromReadable) !== JSON.stringify(toReadable) || (!target && nextValue === null)) {
        setOwn(changes, oldDef.name, { from: fromReadable, to: toReadable });
      } else if (target) {
        // Same name/value may still be useful to report when another option was dropped.
        const existing = Object.hasOwn(changes, oldDef.name) ? changes[oldDef.name] : undefined;
        if (existing) existing.to = toReadable;
      }
    }
    await replaceTaskPropertyValues(ctx, taskId, next);
    if (Object.keys(changes).length) out.set(taskId, changes);
  }
  return out;
}

export async function createProperty(
  ctx: Ctx,
  idOrKey: string,
  input: NewPropertyInput,
): Promise<BoardProperty> {
  return await tx(ctx, async (ctx) => {
    const board = await lockBoard(ctx, idOrKey, "change");
    const boardId = board.id;
    const name = cleanPropertyName(input.name);
    const [countRow] = await ctx.ws
      .select({ n: sql<number>`count(*)` })
      .from(P)
      .where(eq(P.boardId, boardId))
      .limit(1);
    const existingCount = countRow?.n ?? 0;
    if (Number(existingCount) >= BOARD_PROPERTIES_MAX) {
      throw new ServiceError("conflict", `A board can have at most ${BOARD_PROPERTIES_MAX} properties`);
    }
    const [duplicate] = await ctx.ws
      .select({ id: P.id })
      .from(P)
      .where(and(eq(P.boardId, boardId), sql`lower(${P.name}) = lower(${name})`))
      .limit(1);
    if (duplicate) {
      throw new ServiceError("conflict", "property: a property with that name already exists on this board");
    }
    const options = normalizeOptions(input.type, input.options);
    const [max] = await ctx.ws
      .select({ position: sql<number>`coalesce(max(${P.position}), 0)` })
      .from(P)
      .where(eq(P.boardId, boardId))
      .limit(1);
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    await ctx.ws.insert(P).values({
      id,
      boardId,
      name,
      type: input.type,
      options,
      position: Number(max?.position ?? 0) + 1000,
      showInList: input.showInList ?? true,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const property = await requireProperty(ctx, id);
    emitChange(ctx, { entity: "property", id, boardId, action: "created" });
    await logActivity(ctx, {
      boardId,
      action: "property.created",
      details: { name, type: property.type },
    });
    return property;
  });
}

type PropertyTouch = {
  taskId: string;
  boardId: string;
  changes: PropertyChangeMap;
};

async function loadPropertyTasks(
  ctx: Ctx,
  taskIds: string[],
): Promise<Map<string, { id: string; boardId: string; deletedAt: string | null }>> {
  const out = new Map<string, { id: string; boardId: string; deletedAt: string | null }>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    if (!chunk.length) continue;
    for (const row of await ctx.ws
      .select({ id: A.id, boardId: A.boardId, deletedAt: A.deletedAt })
      .from(A)
      .where(inArray(A.id, chunk))) {
      out.set(row.id, row);
    }
  }
  return out;
}

/** Updates each live task once and writes the activity rows and events in task order. */
async function commitPropertyTouches(ctx: Ctx, touches: PropertyTouch[]): Promise<void> {
  if (!touches.length) return;
  const nowIso = ctx.now().toISOString();
  await ctx.ws
    .update(A)
    .set({ updatedAt: nowIso })
    .where(sql`${A.id} = any(${sql.param(touches.map((touch) => touch.taskId))}::text[])`);
  for (const touch of touches) {
    emitChange(ctx, { entity: "task", id: touch.taskId, boardId: touch.boardId, action: "updated" });
  }
  await logActivities(
    ctx,
    touches.map((touch) => ({
      taskId: touch.taskId,
      boardId: touch.boardId,
      action: "task.updated",
      details: { changes: { properties: touch.changes } },
    })),
  );
}

export async function updateProperty(ctx: Ctx, id: string, patch: PropertyPatch): Promise<BoardProperty> {
  return await tx(ctx, async (ctx) => {
    // New options can clear the values tasks hold.
    const before = await lockProperty(ctx, id, patch.options === undefined ? "change" : "exclusive");
    const boardId = before.boardId;
    const values: Partial<NewRow<typeof P>> = {};
    let nextOptions = before.options;
    if (patch.name !== undefined) {
      const name = cleanPropertyName(patch.name);
      const [duplicate] = await ctx.ws
        .select({ id: P.id })
        .from(P)
        .where(and(eq(P.boardId, boardId), sql`lower(${P.name}) = lower(${name})`, ne(P.id, id)))
        .limit(1);
      if (duplicate) {
        throw new ServiceError(
          "conflict",
          "property: a property with that name already exists on this board",
        );
      }
      values.name = name;
    }
    if (patch.options !== undefined) {
      nextOptions = normalizeOptions(before.type, patch.options, before.options);
      values.options = nextOptions;
    }
    if (patch.showInList !== undefined) values.showInList = patch.showInList;
    if (patch.position !== undefined) values.position = patch.position;
    if (Object.keys(values).length) {
      values.updatedAt = ctx.now().toISOString();
      await ctx.ws.update(P).set(values).where(eq(P.id, id));
    }
    const after = await requireProperty(ctx, id);

    if (patch.options !== undefined && isSelectType(before.type)) {
      const kept = new Set(nextOptions.map((option) => option.id));
      const rows = await ctx.ws.select().from(V).where(eq(V.propertyId, id));
      const deleteIds: string[] = [];
      const updates: { taskId: string; value: PropertyValue }[] = [];
      const changed: { taskId: string; from: PropertyValue; to: PropertyValue | null }[] = [];
      for (const row of rows) {
        let nextValue: PropertyValue | null = row.value as PropertyValue;
        if (before.type === "select") {
          if (typeof row.value === "string" && !kept.has(row.value)) nextValue = null;
        } else if (before.type === "multi_select" && Array.isArray(row.value)) {
          const remaining = row.value.filter((value) => typeof value === "string" && kept.has(value));
          nextValue = remaining.length ? remaining : null;
        }
        if (nextValue === null) {
          deleteIds.push(row.taskId);
        } else if (JSON.stringify(nextValue) !== JSON.stringify(row.value)) {
          updates.push({ taskId: row.taskId, value: nextValue });
        } else {
          continue;
        }
        changed.push({ taskId: row.taskId, from: row.value as PropertyValue, to: nextValue });
      }
      if (deleteIds.length) {
        await ctx.ws
          .delete(V)
          .where(and(eq(V.propertyId, id), sql`${V.taskId} = any(${sql.param(deleteIds)}::text[])`));
      }
      for (const chunk of chunks(updates, 1000)) {
        if (!chunk.length) continue;
        const payload = schema.jsonText(chunk.map((item) => ({ task_id: item.taskId, value: item.value })));
        await ctx.ws.execute(
          (workspaceId) => sql`
          update task_property_values as tpv
          set value = v.value
          from jsonb_to_recordset(${payload}::jsonb) as v(task_id text, value jsonb)
          where tpv.workspace_id = ${workspaceId} and tpv.property_id = ${id} and tpv.task_id = v.task_id
        `,
        );
      }
      if (changed.length) {
        const tasks = await loadPropertyTasks(
          ctx,
          changed.map((item) => item.taskId),
        );
        const touches: PropertyTouch[] = [];
        for (const item of changed) {
          const task = tasks.get(item.taskId);
          if (!task || task.deletedAt) continue;
          touches.push({
            taskId: task.id,
            boardId: task.boardId,
            changes: {
              [before.name]: {
                from: readablePropertyValue(before, item.from),
                to: readablePropertyValue(after, item.to),
              },
            },
          });
        }
        await commitPropertyTouches(ctx, touches);
      }
    }

    const changes = diff(before, after);
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "property", id, boardId, action: "updated" });
      await logActivity(ctx, { boardId, action: "property.updated", details: { changes } });
    }
    return after;
  });
}

export async function reorderProperties(ctx: Ctx, idOrKey: string, ids: string[]): Promise<BoardProperty[]> {
  return await tx(ctx, async (ctx) => {
    const board = await lockBoard(ctx, idOrKey, "change");
    const boardId = board.id;
    const live = await ctx.ws.select({ id: P.id }).from(P).where(eq(P.boardId, boardId));
    const known = new Set(live.map((row) => row.id));
    const wanted = [...new Set(ids)];
    if (wanted.length !== ids.length || wanted.length !== known.size || wanted.some((id) => !known.has(id))) {
      throw new ServiceError(
        "invalid",
        "ids: the list must contain every property of the board exactly once",
      );
    }
    const nowIso = ctx.now().toISOString();
    for (const [i, id] of wanted.entries()) {
      await ctx.ws
        .update(P)
        .set({ position: (i + 1) * 1000, updatedAt: nowIso })
        .where(eq(P.id, id));
    }
    for (const id of wanted) emitChange(ctx, { entity: "property", id, boardId, action: "reordered" });
    await logActivity(ctx, { boardId, action: "property.reordered", details: { ids: wanted } });
    return await listProperties(ctx, boardId);
  });
}

/** Hard-deletes a property and every task value for it. */
export async function deleteProperty(ctx: Ctx, id: string): Promise<boolean> {
  return await tx(ctx, async (ctx) => {
    const property = await lockProperty(ctx, id, "exclusive");
    const rows = await ctx.ws.select().from(V).where(eq(V.propertyId, id));
    const affected = new Map<string, PropertyValue[]>();
    for (const row of rows) {
      const list = affected.get(row.taskId);
      if (list) list.push(row.value as PropertyValue);
      else affected.set(row.taskId, [row.value as PropertyValue]);
    }
    await ctx.ws.delete(V).where(eq(V.propertyId, id));
    await ctx.ws.delete(P).where(eq(P.id, id));
    emitChange(ctx, { entity: "property", id, boardId: property.boardId, action: "deleted" });
    await logActivity(ctx, {
      boardId: property.boardId,
      action: "property.deleted",
      details: { name: property.name, type: property.type },
    });
    if (affected.size) {
      const tasks = await loadPropertyTasks(ctx, [...affected.keys()]);
      const touches: PropertyTouch[] = [];
      for (const [taskId, values] of affected) {
        const task = tasks.get(taskId);
        if (!task || task.deletedAt) continue;
        touches.push({
          taskId: task.id,
          boardId: task.boardId,
          changes: {
            [property.name]: {
              from:
                values.length === 1
                  ? readablePropertyValue(property, values[0])
                  : values.map((v) => readablePropertyValue(property, v)),
              to: null,
            },
          },
        });
      }
      await commitPropertyTouches(ctx, touches);
    }
    return true;
  });
}

/** Readable property map keyed by property name for a task. */
export async function readableTaskProperties(
  ctx: Ctx,
  boardId: string,
  raw: Record<string, unknown>,
  defs?: BoardProperty[],
): Promise<Record<string, unknown>> {
  const resolved = defs ?? (await listProperties(ctx, boardId));
  const out: Record<string, unknown> = {};
  for (const def of resolved) {
    if (raw[def.id] === undefined) continue;
    setOwn(out, def.name, readablePropertyValue(def, raw[def.id]));
  }
  return out;
}
