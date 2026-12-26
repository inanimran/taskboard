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
import { logActivity } from "./activity";
import { requireBoard } from "./boards";
import { diff } from "./shared";

export type PropertyOption = { id: string; name: string; color: string | null };
export type BoardProperty = typeof schema.boardProperties.$inferSelect;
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

export function getProperty(ctx: Ctx, id: string): BoardProperty | null {
  return ctx.db.select().from(P).where(eq(P.id, id)).get() ?? null;
}

export function requireProperty(ctx: Ctx, id: string): BoardProperty {
  const property = getProperty(ctx, id);
  if (!property) throw new ServiceError("not_found", "Property not found");
  return property;
}

export function listProperties(ctx: Ctx, idOrKey: string): BoardProperty[] {
  const board = requireBoard(ctx, idOrKey);
  return ctx.db
    .select()
    .from(P)
    .where(eq(P.boardId, board.id))
    .orderBy(asc(P.position), asc(P.name), asc(P.id))
    .all();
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

function valuesOfTask(ctx: Ctx, taskId: string): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  const rows = ctx.db.select().from(V).where(eq(V.taskId, taskId)).orderBy(asc(V.propertyId)).all();
  for (const row of rows) out[row.propertyId] = row.value as PropertyValue;
  return out;
}

export function taskPropertyValuesRaw(ctx: Ctx, taskId: string): Record<string, PropertyValue> {
  return valuesOfTask(ctx, taskId);
}

export function replaceTaskPropertyValues(ctx: Ctx, taskId: string, values: Record<string, unknown>): void {
  ctx.db.delete(V).where(eq(V.taskId, taskId)).run();
  for (const propertyId of Object.keys(values).sort()) {
    const value = values[propertyId];
    if (value === null || value === undefined) continue;
    ctx.db.insert(V).values({ taskId, propertyId, value }).run();
  }
}

export function copyTaskPropertyValues(ctx: Ctx, fromTaskId: string, toTaskId: string): void {
  const values = valuesOfTask(ctx, fromTaskId);
  for (const propertyId of Object.keys(values).sort()) {
    ctx.db.insert(V).values({ taskId: toTaskId, propertyId, value: values[propertyId] }).run();
  }
}

/**
 * Applies a partial property map to a task, validating each value against its definition.
 * Returns readable changes keyed by property name; only the keys present in `input` are touched.
 */
export function applyTaskProperties(
  ctx: Ctx,
  boardId: string,
  taskId: string,
  input: Record<string, unknown> | undefined,
): { changed: boolean; changes: PropertyChangeMap } {
  const changes: PropertyChangeMap = {};
  if (input === undefined) return { changed: false, changes };
  const defs = listProperties(ctx, boardId);
  const current = valuesOfTask(ctx, taskId);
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
  if (Object.keys(changes).length) replaceTaskPropertyValues(ctx, taskId, next);
  return { changed: Object.keys(changes).length > 0, changes };
}

/** Readable old/new changes between two raw property maps, resolving definitions by id. */
export function describeTaskPropertyChanges(
  ctx: Ctx,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): PropertyChangeMap {
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (!ids.length) return {};
  const defs = new Map(
    ctx.db
      .select()
      .from(P)
      .where(inArray(P.id, ids))
      .all()
      .map((def) => [def.id, def]),
  );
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
export function migrateTaskPropertyValues(
  ctx: Ctx,
  taskIds: string[],
  targetBoardId: string,
): Map<string, PropertyChangeMap> {
  const out = new Map<string, PropertyChangeMap>();
  if (!taskIds.length) return out;
  const targetDefs = ctx.db
    .select()
    .from(P)
    .where(eq(P.boardId, targetBoardId))
    .orderBy(asc(P.position), asc(P.name), asc(P.id))
    .all();
  const targetByName = new Map(targetDefs.map((def) => [def.name.toLowerCase(), def]));
  const oldRows = ctx.db
    .select({
      taskId: V.taskId,
      propertyId: V.propertyId,
      value: V.value,
      def: P,
    })
    .from(V)
    .innerJoin(P, eq(P.id, V.propertyId))
    .where(inArray(V.taskId, taskIds))
    .all();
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
    replaceTaskPropertyValues(ctx, taskId, next);
    if (Object.keys(changes).length) out.set(taskId, changes);
  }
  return out;
}

export function createProperty(ctx: Ctx, idOrKey: string, input: NewPropertyInput): BoardProperty {
  return tx(ctx, () => {
    const board = requireBoard(ctx, idOrKey);
    const boardId = board.id;
    const name = cleanPropertyName(input.name);
    const existingCount =
      ctx.db.select({ n: sql<number>`count(*)` }).from(P).where(eq(P.boardId, boardId)).get()?.n ?? 0;
    if (Number(existingCount) >= BOARD_PROPERTIES_MAX) {
      throw new ServiceError("conflict", `A board can have at most ${BOARD_PROPERTIES_MAX} properties`);
    }
    const duplicate = ctx.db
      .select({ id: P.id })
      .from(P)
      .where(and(eq(P.boardId, boardId), sql`lower(${P.name}) = ${name.toLowerCase()}`))
      .get();
    if (duplicate) {
      throw new ServiceError("conflict", "property: a property with that name already exists on this board");
    }
    const options = normalizeOptions(input.type, input.options);
    const max = ctx.db
      .select({ position: sql<number>`coalesce(max(${P.position}), 0)` })
      .from(P)
      .where(eq(P.boardId, boardId))
      .get();
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    ctx.db
      .insert(P)
      .values({
        id,
        boardId,
        name,
        type: input.type,
        options,
        position: (max?.position ?? 0) + 1000,
        showInList: input.showInList ?? true,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    const property = requireProperty(ctx, id);
    emitChange(ctx, { entity: "property", id, boardId, action: "created" });
    logActivity(ctx, {
      boardId,
      action: "property.created",
      details: { name, type: property.type },
    });
    return property;
  });
}

function touchTaskWithPropertyChanges(
  ctx: Ctx,
  task: { id: string; boardId: string; deletedAt: string | null },
  changes: PropertyChangeMap,
): void {
  if (!Object.keys(changes).length || task.deletedAt) return;
  const nowIso = ctx.now().toISOString();
  ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, task.id)).run();
  emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
  logActivity(ctx, {
    taskId: task.id,
    boardId: task.boardId,
    action: "task.updated",
    details: { changes: { properties: changes } },
  });
}

export function updateProperty(ctx: Ctx, id: string, patch: PropertyPatch): BoardProperty {
  return tx(ctx, () => {
    const before = requireProperty(ctx, id);
    const boardId = before.boardId;
    const values: Partial<typeof P.$inferInsert> = {};
    let nextOptions = before.options;
    if (patch.name !== undefined) {
      const name = cleanPropertyName(patch.name);
      const duplicate = ctx.db
        .select({ id: P.id })
        .from(P)
        .where(and(eq(P.boardId, boardId), sql`lower(${P.name}) = ${name.toLowerCase()}`, ne(P.id, id)))
        .get();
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
      ctx.db.update(P).set(values).where(eq(P.id, id)).run();
    }
    const after = requireProperty(ctx, id);

    if (patch.options !== undefined && isSelectType(before.type)) {
      const kept = new Set(nextOptions.map((option) => option.id));
      const rows = ctx.db.select().from(V).where(eq(V.propertyId, id)).all();
      for (const row of rows) {
        const task = ctx.db
          .select({ id: A.id, boardId: A.boardId, deletedAt: A.deletedAt })
          .from(A)
          .where(eq(A.id, row.taskId))
          .get();
        if (!task) continue;
        let nextValue: PropertyValue | null = row.value as PropertyValue;
        if (before.type === "select") {
          if (typeof row.value === "string" && !kept.has(row.value)) nextValue = null;
        } else if (before.type === "multi_select" && Array.isArray(row.value)) {
          const remaining = row.value.filter((value) => typeof value === "string" && kept.has(value));
          nextValue = remaining.length ? remaining : null;
        }
        if (nextValue === null) {
          ctx.db
            .delete(V)
            .where(and(eq(V.taskId, row.taskId), eq(V.propertyId, id)))
            .run();
        } else if (JSON.stringify(nextValue) !== JSON.stringify(row.value)) {
          ctx.db
            .update(V)
            .set({ value: nextValue })
            .where(and(eq(V.taskId, row.taskId), eq(V.propertyId, id)))
            .run();
        } else {
          continue;
        }
        touchTaskWithPropertyChanges(ctx, task, {
          [before.name]: {
            from: readablePropertyValue(before, row.value),
            to: readablePropertyValue(after, nextValue),
          },
        });
      }
    }

    const changes = diff(before, after);
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "property", id, boardId, action: "updated" });
      logActivity(ctx, { boardId, action: "property.updated", details: { changes } });
    }
    return after;
  });
}

export function reorderProperties(ctx: Ctx, idOrKey: string, ids: string[]): BoardProperty[] {
  return tx(ctx, () => {
    const board = requireBoard(ctx, idOrKey);
    const boardId = board.id;
    const live = ctx.db.select({ id: P.id }).from(P).where(eq(P.boardId, boardId)).all();
    const known = new Set(live.map((row) => row.id));
    const wanted = [...new Set(ids)];
    if (wanted.length !== ids.length || wanted.length !== known.size || wanted.some((id) => !known.has(id))) {
      throw new ServiceError(
        "invalid",
        "ids: the list must contain every property of the board exactly once",
      );
    }
    const nowIso = ctx.now().toISOString();
    wanted.forEach((id, i) => {
      ctx.db
        .update(P)
        .set({ position: (i + 1) * 1000, updatedAt: nowIso })
        .where(eq(P.id, id))
        .run();
    });
    for (const id of wanted) emitChange(ctx, { entity: "property", id, boardId, action: "reordered" });
    logActivity(ctx, { boardId, action: "property.reordered", details: { ids: wanted } });
    return listProperties(ctx, boardId);
  });
}

/** Hard-deletes a property and every task value for it. */
export function deleteProperty(ctx: Ctx, id: string): boolean {
  return tx(ctx, () => {
    const property = requireProperty(ctx, id);
    const rows = ctx.db.select().from(V).where(eq(V.propertyId, id)).all();
    const affected = new Map<string, PropertyValue[]>();
    for (const row of rows) {
      const list = affected.get(row.taskId);
      if (list) list.push(row.value as PropertyValue);
      else affected.set(row.taskId, [row.value as PropertyValue]);
    }
    ctx.db.delete(V).where(eq(V.propertyId, id)).run();
    ctx.db.delete(P).where(eq(P.id, id)).run();
    emitChange(ctx, { entity: "property", id, boardId: property.boardId, action: "deleted" });
    logActivity(ctx, {
      boardId: property.boardId,
      action: "property.deleted",
      details: { name: property.name, type: property.type },
    });
    for (const [taskId, values] of affected) {
      const task = ctx.db
        .select({ id: A.id, boardId: A.boardId, deletedAt: A.deletedAt })
        .from(A)
        .where(eq(A.id, taskId))
        .get();
      if (!task) continue;
      touchTaskWithPropertyChanges(ctx, task, {
        [property.name]: {
          from:
            values.length === 1
              ? readablePropertyValue(property, values[0])
              : values.map((v) => readablePropertyValue(property, v)),
          to: null,
        },
      });
    }
    return true;
  });
}

/** Readable property map keyed by property name for a task. */
export function readableTaskProperties(
  ctx: Ctx,
  boardId: string,
  raw: Record<string, unknown>,
  defs: BoardProperty[] = listProperties(ctx, boardId),
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const def of defs) {
    if (raw[def.id] === undefined) continue;
    setOwn(out, def.name, readablePropertyValue(def, raw[def.id]));
  }
  return out;
}
