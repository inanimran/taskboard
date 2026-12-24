import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CalendarQuery,
  HomeQuery,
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
import { invalidateTaskViews } from "./taskCaches";

export function useSettings() {
  return useQuery(settingsQuery);
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Omit<SettingsPatch, "defaultStages">) => api.settings.update(patch),
    onSuccess: (updated) => {
      qc.setQueryData(queryKeys.settings, withCachedDefaultStages(qc, updated));
      // A new time zone moves every day boundary.
      invalidateTaskViews(qc);
    },
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}

export function useHome(query?: HomeQuery) {
  return useQuery(
    query ? { queryKey: queryKeys.home(query), queryFn: () => api.home.get(query) } : homeQuery,
  );
}

/** Tasks due in a range. Stepping to a month that isn't loaded keeps the old one until it arrives. */
export function useCalendar({ from, to }: CalendarQuery) {
  const qc = useQueryClient();
  const enabled = Boolean(from && to);
  const result = useQuery({
    ...calendarQuery({ from, to }),
    enabled,
    placeholderData: keepPreviousData,
  });
  const loaded = result.isSuccess && !result.isPlaceholderData;
  useEffect(() => {
    if (enabled && loaded) preloadAdjacentMonths(qc, { from, to });
  }, [qc, enabled, loaded, from, to]);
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
