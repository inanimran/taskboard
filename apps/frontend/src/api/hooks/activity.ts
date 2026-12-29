import {
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { appendPage, type Feed, mergeNewest, toFeed } from "../../lib/activityFeed";
import { recoverInterval } from "../client";
import { queryKeys } from "../keys";
import { boardsQuery, settingsQuery } from "../queries";
import { apiOf } from "../scope";

export type ActivityFilter = { actor?: "agents" | "me"; board?: string };

const PAGE = 40;
/** Pages to catch up with before the list starts over instead. */
const CATCH_UP_PAGES = 5;

const fetchPage = async (qc: QueryClient, { actor, board }: ActivityFilter, limit: number, cursor?: string) =>
  toFeed(await apiOf(qc).activity.feed({ actor, boardId: board, limit, cursor }));

/**
 * One query holds all loaded pages. Every change refreshes it, which only asks for the newest page and
 * puts it on top; `loadMore` adds pages at the end.
 */
export const feedQuery = (qc: QueryClient, filter: ActivityFilter) => {
  const queryKey = queryKeys.activityFeed(filter);
  return queryOptions({
    queryKey,
    queryFn: async (): Promise<Feed & { filter: ActivityFilter }> => {
      let page = await fetchPage(qc, filter, PAGE);
      const first = page;
      for (let extra = 0; ; extra += 1) {
        // Read at the last moment: more pages may have been added meanwhile.
        const merged = mergeNewest(qc.getQueryData<Feed>(queryKey), page);
        if (merged) return { ...merged, filter };
        if (extra === CATCH_UP_PAGES || page.nextCursor === null) return { ...first, filter };
        const next = await fetchPage(qc, filter, 100, page.nextCursor);
        page = { entries: [...page.entries, ...next.entries], nextCursor: next.nextCursor };
      }
    },
    // Comparing thousands of entries costs more than it saves; the merge keeps what didn't change.
    structuralSharing: false,
    refetchInterval: recoverInterval,
  });
};

export function preloadActivity(qc: QueryClient, { actor, board }: ActivityFilter): void {
  void qc.prefetchQuery(boardsQuery());
  void qc.prefetchQuery(settingsQuery);
  void qc.prefetchQuery(unseenQuery);
  void qc.prefetchQuery(feedQuery(qc, { actor, board }));
}

export function useActivityFeed(filter: ActivityFilter) {
  const qc = useQueryClient();
  const query = useQuery({ ...feedQuery(qc, filter), placeholderData: keepPreviousData });
  const loadingRef = useRef<string | null>(null);
  const [failedCursor, setFailedCursor] = useState<string | null>(null);
  const cursor = query.isPlaceholderData ? null : (query.data?.nextCursor ?? null);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingRef.current === cursor) return;
    loadingRef.current = cursor;
    setFailedCursor(null);
    try {
      const page = await fetchPage(qc, filter, PAGE, cursor);
      qc.setQueryData<Feed & { filter: ActivityFilter }>(
        queryKeys.activityFeed(filter),
        (feed) => feed && { ...feed, ...appendPage(feed, cursor, page) },
      );
    } catch {
      setFailedCursor(cursor);
    } finally {
      loadingRef.current = null;
    }
  }, [qc, filter, cursor]);

  return {
    ...query,
    hasMore: cursor !== null,
    loadMore,
    moreFailed: cursor !== null && failedCursor === cursor,
  };
}

export const unseenQuery = queryOptions({
  queryKey: queryKeys.activityUnseen,
  queryFn: ({ client }) => apiOf(client).activity.unseen(),
});

/** What waits for the owner's eyes: changes by agents, their open questions, and missed reminders. */
export function useUnseen() {
  return useQuery(unseenQuery).data;
}
