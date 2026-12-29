import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  CalendarQuery,
  HomeQuery,
  OwnSettings,
  OwnSettingsPatch,
  Settings,
  SettingsPatch,
  TokenCreateInput,
  TrashQuery,
} from "@taskboard/client";
import { useEffect } from "react";
import { invalidateBoardViews } from "../board-hooks";
import { api, queryClient } from "../client";
import { withCachedDefaultStages } from "../defaultStages";
import { queryKeys } from "../keys";
import { calendarQuery, homeQuery, preloadAdjacentMonths, settingsQuery } from "../queries";
import { apiOf } from "../scope";
import { applySettingsPatch, restoredSettings, settingsInvalidation } from "../settingsOptimistic";
import { invalidateTaskViews } from "./taskCaches";

export function useSettings({ enabled = true } = {}) {
  return useQuery({ ...settingsQuery, enabled });
}

/** One's own time zone and time format where there is no workspace; inside one `useSettings` has them. */
export function useOwnSettings(enabled = true) {
  return useQuery<OwnSettings>(
    { queryKey: queryKeys.ownSettings, queryFn: () => api.ownSettings.get(), enabled },
    queryClient,
  );
}

export function useUpdateOwnSettings() {
  return useMutation(
    {
      mutationFn: (patch: OwnSettingsPatch) => api.ownSettings.update(patch),
      onMutate: (patch) => {
        void queryClient.cancelQueries({ queryKey: queryKeys.ownSettings });
        const previous = queryClient.getQueryData<OwnSettings>(queryKeys.ownSettings);
        if (previous) queryClient.setQueryData(queryKeys.ownSettings, { ...previous, ...patch });
        return { previous };
      },
      onSuccess: (updated) => queryClient.setQueryData(queryKeys.ownSettings, updated),
      onError: (_error, _patch, context) => {
        if (context?.previous) queryClient.setQueryData(queryKeys.ownSettings, context.previous);
      },
    },
    queryClient,
  );
}

/** A person's own time zone and format, their default board here, and the workspace's shared settings. */
export type ShownSettingsPatch = { personal?: SettingsPatch["personal"] & OwnSettingsPatch } & Pick<
  SettingsPatch,
  "shared"
>;

async function saveSettings(qc: QueryClient, { personal, shared }: ShownSettingsPatch): Promise<Settings> {
  const { defaultBoardId, ...own } = personal ?? {};
  if (Object.keys(own).length)
    queryClient.setQueryData(queryKeys.ownSettings, await api.ownSettings.update(own));
  return await apiOf(qc).settings.update({
    ...(defaultBoardId === undefined ? {} : { personal: { defaultBoardId } }),
    ...(shared === undefined ? {} : { shared }),
  });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: ShownSettingsPatch) => saveSettings(qc, patch),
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
    query
      ? { queryKey: queryKeys.home(query), queryFn: ({ client }) => apiOf(client).home.get(query) }
      : homeQuery,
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
    queryFn: ({ client }) => apiOf(client).trash.list(query),
  });
}

export function useRestoreTrash() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (batchId: string) => apiOf(qc).trash.restore(batchId),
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
    queryFn: ({ client }) => apiOf(client).tokens.list(),
  });
}

export function useCreateToken() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (input: TokenCreateInput) => apiOf(qc).tokens.create(input),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.tokens });
    },
  });
}

export function useRevokeToken() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).tokens.delete(id),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.tokens });
    },
  });
}
