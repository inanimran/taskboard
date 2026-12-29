import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BoardProperty,
  NewPropertyInput,
  PropertyOption,
  PropertyPatch,
  PropertyType,
  PropertyValue,
} from "@taskboard/client";
import { PROPERTY_OPTIONS_MAX, PROPERTY_TYPES } from "@taskboard/core/browser";
import {
  AlignLeft,
  Calendar,
  CheckSquare,
  CircleDot,
  Hash,
  Link2,
  List,
  type LucideIcon,
} from "lucide-react";
import { formatDue, type TimeFormat } from "../../lib/date";
import { recoverInterval } from "../client";
import { queryKeys } from "../keys";
import { propertiesQuery } from "../queries";
import { apiOf } from "../scope";
import { invalidateTaskViews, resolveBoardKeys } from "./taskCaches";

export type PropertyTypeMeta = { label: string; icon: LucideIcon };

export const PROPERTY_TYPE_META: Record<PropertyType, PropertyTypeMeta> = {
  text: { label: "Text", icon: AlignLeft },
  number: { label: "Number", icon: Hash },
  select: { label: "Select", icon: CircleDot },
  multi_select: { label: "Multi-select", icon: List },
  date: { label: "Date", icon: Calendar },
  checkbox: { label: "Checkbox", icon: CheckSquare },
  url: { label: "URL", icon: Link2 },
};

export const PROPERTY_TYPE_OPTIONS = PROPERTY_TYPES.map((value) => ({
  value,
  label: PROPERTY_TYPE_META[value].label,
}));

export function propertyTypeLabel(type: PropertyType | string): string {
  return PROPERTY_TYPE_META[type as PropertyType]?.label ?? type;
}

export type ParsedPropertyValue<T> = { ok: true; value: T } | { ok: false };

export function parsePropertyNumber(raw: string): ParsedPropertyValue<number | null> {
  const text = raw.trim();
  if (!text) return { ok: true, value: null };
  const value = Number(text);
  if (!Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}

export function parsePropertyUrl(raw: string): ParsedPropertyValue<string | null> {
  const text = raw.trim();
  if (!text) return { ok: true, value: null };
  const candidate = text.includes("://") ? text : `https://${text}`;
  if (/\s/.test(candidate)) return { ok: false };
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false };
  return { ok: true, value: candidate };
}

export function stripUrlScheme(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
}

export function propertyValueIsEmpty(value: PropertyValue | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function optionName(property: Pick<BoardProperty, "options">, id: string): string {
  return property.options.find((option) => option.id === id)?.name ?? "";
}

/** A display string for a property value; empty when the property has no value. */
export function formatPropertyValue(
  property: Pick<BoardProperty, "type" | "options">,
  value: PropertyValue | null | undefined,
  opts: { tz?: string; timeFormat?: TimeFormat } = {},
): string {
  if (propertyValueIsEmpty(value)) return "";
  switch (property.type as PropertyType) {
    case "text":
    case "url":
      return typeof value === "string" ? value : "";
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    case "checkbox":
      return value === true ? "true" : value === false ? "false" : "";
    case "date":
      return typeof value === "string"
        ? (formatDue(value, {
            tz: opts.tz ?? "UTC",
            ...(opts.timeFormat ? { timeFormat: opts.timeFormat } : {}),
          }) ?? value)
        : "";
    case "select":
      return typeof value === "string" ? optionName(property, value) : "";
    case "multi_select": {
      if (!Array.isArray(value)) return "";
      const ids = value.filter((item): item is string => typeof item === "string");
      const ordered = property.options
        .filter((option) => ids.includes(option.id))
        .map((option) => option.name);
      const known = new Set(property.options.map((option) => option.id));
      const rest = ids.filter((id) => !known.has(id));
      return [...ordered, ...rest].join(", ");
    }
    default:
      return "";
  }
}

/** The value a task field editor opens with for a scalar property. */
export function propertyInputValue(
  property: Pick<BoardProperty, "type">,
  value: PropertyValue | undefined,
): string {
  if (value === undefined || value === null) return "";
  if (property.type === "text" || property.type === "url" || property.type === "date") {
    return typeof value === "string" ? value : "";
  }
  if (property.type === "number")
    return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  return "";
}

/** Merges a task property patch into cached values, treating null/empty values as removal. */
export function mergePropertyPatch(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (
      value === null ||
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && value.length === 0)
    ) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next;
}

type PropertyOptionInput = NonNullable<PropertyPatch["options"]>[number];

let tempSeq = 0;
function tempId(prefix: string): string {
  tempSeq += 1;
  return `${prefix}-${tempSeq}`;
}

export function optimisticPropertyOptions(
  existing: PropertyOption[],
  input: PropertyOptionInput[],
): PropertyOption[] {
  return input.map((item) => {
    const sameName = existing.find((option) => option.name.toLowerCase() === item.name.toLowerCase());
    return {
      id: item.id ?? sameName?.id ?? tempId("temp-option"),
      name: item.name,
      color: item.color ?? null,
    };
  });
}

/** The property list after a patch, before the server answers. */
export function optimisticUpdateProperty(
  properties: BoardProperty[] | undefined,
  id: string,
  patch: PropertyPatch,
): BoardProperty[] | undefined {
  if (!properties) return properties;
  let changed = false;
  const next = properties.map((property) => {
    if (property.id !== id) return property;
    changed = true;
    return {
      ...property,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.showInList !== undefined ? { showInList: patch.showInList } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
      ...(patch.options !== undefined
        ? { options: optimisticPropertyOptions(property.options, patch.options) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
  });
  return changed ? next : properties;
}

/** The property list in the requested order, or the same list when the ids don't describe it. */
export function optimisticReorderProperties(
  properties: BoardProperty[] | undefined,
  ids: string[],
): BoardProperty[] | undefined {
  if (!properties) return properties;
  if (ids.length !== properties.length) return properties;
  const byId = new Map(properties.map((property) => [property.id, property]));
  const seen = new Set<string>();
  const ordered: BoardProperty[] = [];
  for (const id of ids) {
    const property = byId.get(id);
    if (!property || seen.has(id)) return properties;
    seen.add(id);
    ordered.push(property);
  }
  return ordered.map((property, index) => ({ ...property, position: (index + 1) * 1000 }));
}

function propertyQueries(qc: QueryClient) {
  return qc
    .getQueriesData<BoardProperty[]>({ queryKey: ["board"] })
    .filter(
      (entry): entry is [readonly unknown[], BoardProperty[]] =>
        entry[0][2] === "properties" && Array.isArray(entry[1]),
    );
}

function boardIdOfProperty(qc: QueryClient, id: string): string | undefined {
  for (const [key, properties] of propertyQueries(qc)) {
    if (properties.some((property) => property.id === id)) return String(key[1]);
  }
  return undefined;
}

function findProperty(qc: QueryClient, id: string): BoardProperty | undefined {
  for (const [, properties] of propertyQueries(qc)) {
    const found = properties.find((property) => property.id === id);
    if (found) return found;
  }
  return undefined;
}

function restorePropertyCache(
  qc: QueryClient,
  key: readonly unknown[],
  previous: BoardProperty[] | undefined,
) {
  if (previous === undefined) qc.removeQueries({ queryKey: key, exact: true });
  else qc.setQueryData<BoardProperty[]>(key, previous);
}

function invalidateBoard(propertiesBoardId: string, qc: QueryClient) {
  for (const key of resolveBoardKeys(qc, propertiesBoardId)) {
    void qc.invalidateQueries({ queryKey: queryKeys.board(key) });
  }
}

export function useBoardProperties(boardId: string | undefined) {
  return useQuery({
    ...propertiesQuery(boardId ?? ""),
    enabled: Boolean(boardId),
    refetchInterval: recoverInterval,
  });
}

export function useCreateProperty() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, input }: { boardId: string; input: NewPropertyInput }) =>
      apiOf(qc).properties.create(boardId, input),
    onMutate: async ({ boardId, input }) => {
      const key = queryKeys.properties(boardId);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<BoardProperty[]>(key);
      const now = new Date().toISOString();
      const temp: BoardProperty = {
        id: tempId("temp-property"),
        boardId,
        name: input.name.trim(),
        type: input.type,
        options:
          input.type === "select" || input.type === "multi_select"
            ? optimisticPropertyOptions([], input.options ?? [])
            : [],
        position: Math.max(0, ...(previous ?? []).map((property) => property.position)) + 1000,
        showInList: input.showInList ?? true,
        createdAt: now,
        updatedAt: now,
      };
      qc.setQueryData<BoardProperty[]>(key, [...(previous ?? []), temp]);
      return { key, previous, tempId: temp.id, boardId };
    },
    onSuccess: (created, _vars, ctx) => {
      if (!ctx) return;
      qc.setQueryData<BoardProperty[]>(ctx.key, (prev) =>
        prev ? prev.map((property) => (property.id === ctx.tempId ? created : property)) : [created],
      );
    },
    onError: (_err, _vars, ctx) => {
      if (ctx) restorePropertyCache(qc, ctx.key, ctx.previous);
    },
    onSettled: (_data, _err, _vars, ctx) => {
      if (!ctx) return;
      invalidateBoard(ctx.boardId, qc);
      void qc.invalidateQueries({ queryKey: queryKeys.properties(ctx.boardId) });
    },
  });
}

export type UpdatePropertyVars = { id: string; patch: PropertyPatch; boardId?: string };

export function useUpdateProperty() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: UpdatePropertyVars) => apiOf(qc).properties.update(id, patch),
    onMutate: async ({ id, patch, boardId }) => {
      const resolvedBoardId = boardId ?? boardIdOfProperty(qc, id);
      if (!resolvedBoardId) return { key: null, previous: undefined, resolvedBoardId: undefined };
      const key = queryKeys.properties(resolvedBoardId);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<BoardProperty[]>(key);
      qc.setQueryData<BoardProperty[]>(key, (prev) => optimisticUpdateProperty(prev, id, patch));
      return { key, previous, resolvedBoardId };
    },
    onSuccess: (updated, vars, ctx) => {
      const resolvedBoardId = ctx?.resolvedBoardId ?? vars.boardId ?? updated.boardId;
      if (!resolvedBoardId) return;
      const key = queryKeys.properties(resolvedBoardId);
      qc.setQueryData<BoardProperty[]>(key, (prev) =>
        prev?.map((property) => (property.id === updated.id ? updated : property)),
      );
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.key && ctx.resolvedBoardId) restorePropertyCache(qc, ctx.key, ctx.previous);
    },
    onSettled: (_updated, _err, vars, ctx) => {
      const resolvedBoardId = ctx?.resolvedBoardId ?? vars.boardId ?? boardIdOfProperty(qc, vars.id);
      if (!resolvedBoardId) return;
      invalidateBoard(resolvedBoardId, qc);
      void qc.invalidateQueries({ queryKey: queryKeys.properties(resolvedBoardId) });
      // Removing or renaming options can clear or change task values.
      if (vars.patch.options !== undefined) invalidateTaskViews(qc);
    },
  });
}

export function useReorderProperties(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => apiOf(qc).properties.reorder(boardId, ids),
    onMutate: async (ids) => {
      const key = queryKeys.properties(boardId);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<BoardProperty[]>(key);
      qc.setQueryData<BoardProperty[]>(key, (prev) => optimisticReorderProperties(prev, ids));
      return { key, previous };
    },
    onSuccess: (properties, _ids, ctx) => {
      if (ctx) qc.setQueryData<BoardProperty[]>(ctx.key, properties);
    },
    onError: (_err, _ids, ctx) => {
      if (ctx) restorePropertyCache(qc, ctx.key, ctx.previous);
    },
    onSettled: () => invalidateBoard(boardId, qc),
  });
}

export function useDeleteProperty() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; boardId?: string }) => apiOf(qc).properties.delete(id),
    onMutate: async ({ id, boardId }) => {
      const resolvedBoardId = boardId ?? boardIdOfProperty(qc, id);
      if (!resolvedBoardId) return { key: null, previous: undefined, resolvedBoardId: undefined };
      const key = queryKeys.properties(resolvedBoardId);
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<BoardProperty[]>(key);
      const removed = previous?.find((property) => property.id === id);
      qc.setQueryData<BoardProperty[]>(key, (prev) => prev?.filter((property) => property.id !== id));
      return { key, previous, resolvedBoardId, removed };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.key && ctx.resolvedBoardId) restorePropertyCache(qc, ctx.key, ctx.previous);
    },
    onSuccess: (_data, _vars, ctx) => {
      if (!ctx?.resolvedBoardId) return;
      invalidateBoard(ctx.resolvedBoardId, qc);
      invalidateTaskViews(qc);
    },
    onSettled: (_data, _err, vars, ctx) => {
      const resolvedBoardId = ctx?.resolvedBoardId ?? vars.boardId ?? boardIdOfProperty(qc, vars.id);
      if (resolvedBoardId) {
        void qc.invalidateQueries({ queryKey: queryKeys.properties(resolvedBoardId) });
      }
    },
  });
}

/** Reads a property from the server so option edits merge with changes made elsewhere. */
export async function fetchFreshProperty(
  qc: QueryClient,
  property: Pick<BoardProperty, "id" | "boardId">,
): Promise<BoardProperty | undefined> {
  const properties = await apiOf(qc).properties.list(property.boardId);
  return properties.find((item) => item.id === property.id);
}

export { findProperty, PROPERTY_OPTIONS_MAX };
