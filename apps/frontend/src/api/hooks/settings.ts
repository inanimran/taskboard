import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CalendarQuery,
  HomeQuery,
  OwnSettingsPatch,
  Settings,
  SettingsPatch,
  TokenCreateInput,
  TrashQuery,
} from "@taskboard/client";
import { useEffect } from "react";
import { invalidateBoardViews } from "../board-hooks";
import { api } from "../client";
import { withCachedDefaultStages } from "../defaultStages";
import { queryKeys } from "../keys";
import { calendarQuery, homeQuery, preloadAdjacentMonths, settingsQuery } from "../queries";
import { applySettingsPatch, restoredSettings, settingsInvalidation } from "../settingsOptimistic";
import { invalidateTaskViews } from "./taskCaches";

export function useSettings() {
  return useQuery(settingsQuery);
}

/** A person's own time zone and format, their default board here, and the workspace's shared settings. */
export type ShownSettingsPatch = { personal?: SettingsPatch["personal"] & OwnSettingsPatch } & Pick<
  SettingsPatch,
  "shared"
>;

async function saveSettings({ personal, shared }: ShownSettingsPatch): Promise<Settings> {
  const { defaultBoardId, ...own } = personal ?? {};
  if (Object.keys(own).length) await api.ownSettings.update(own);
  return await api.settings.update({
    ...(defaultBoardId === undefined ? {} : { personal: { defaultBoardId } }),
    ...(shared === undefined ? {} : { shared }),
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: saveSettings,
    onMutate: (patch) => {
      void qc.cancelQueries({ queryKey: queryKeys.settings });
      const previous = qc.getQueryData<Settings>(queryKeys.settings);
      if (previous) qc.setQueryData<Settings>(queryKeys.settings, applySettingsPatch(previous, patch));
      return { previous };
    },
    onSuccess: (updated, patch) => {
      qc.setQueryData(queryKeys.settings, withCachedDefaultStages(qc, updated));
      const effect = settingsInvalidation(patch);
      // A new time zone moves every day boundary; a new default board changes quick-add targets.
      if (effect.taskViews) invalidateTaskViews(qc);
      if (effect.boards) void qc.invalidateQueries({ queryKey: queryKeys.boards() });
      if (effect.boardDetails) {
        void qc.invalidateQueries({
          predicate: ({ queryKey }) => queryKey[0] === "board" && queryKey.length === 2,
        });
      }
    },
    onError: (_error, _patch, context) => {
      const previous = restoredSettings(context?.previous);
      if (previous) qc.setQueryData(queryKeys.settings, previous);
    },
  });
}

export function useHome(query?: HomeQuery) {
  return useQuery(
    query ? { queryKey: queryKeys.home(query), queryFn: () => api.home.get(query) } : homeQuery,
  );
}

/** Tasks due in a range. Stepping to a month that isn't loaded keeps the old one until it arrives. */
export function useCalendar(query: CalendarQuery) {
  const { from, to } = query;
  const qc = useQueryClient();
  const enabled = Boolean(from && to);
  const result = useQuery({
    ...calendarQuery(query),
    enabled,
    placeholderData: keepPreviousData,
  });
  const loaded = result.isSuccess && !result.isPlaceholderData;
  const assigneeId = query.assigneeId;
  useEffect(() => {
    if (enabled && loaded) preloadAdjacentMonths(qc, { from, to, assigneeId });
  }, [qc, enabled, loaded, from, to, assigneeId]);
  return result;
}

export function useTrash(query?: TrashQuery) {
  return useQuery({
    queryKey: queryKeys.trash(query),
    queryFn: () => api.trash.list(query),
  });
}

export function useRestoreTrash() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (batchId: string) => api.trash.restore(batchId),
    onSettled: () => {
      invalidateBoardViews(qc);
      void qc.invalidateQueries({ queryKey: queryKeys.trash() });
      void qc.invalidateQueries({ queryKey: queryKeys.users, refetchType: "none" });
    },
  });
}

export function useTokens({ enabled = true } = {}) {
  return useQuery({
    enabled,
    queryKey: queryKeys.tokens,
    queryFn: () => api.tokens.list(),
  });
}

export function useCreateToken() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (input: TokenCreateInput) => api.tokens.create(input),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.tokens });
    },
  });
}

export function useRevokeToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.tokens.delete(id),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.tokens });
    },
  });
}
