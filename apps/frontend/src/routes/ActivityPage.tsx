import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import type { ActivityFeedEntry } from "@taskboard/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ActivityFilter,
  useActivityFeed,
  useBoards,
  useMarkAgentChangesSeen,
  useSettings,
  useUnseen,
} from "../api/hooks";
import { ActivityList, type ShownRange } from "../components/activity/ActivityList";
import { NoActivity } from "../components/states/NoActivity";
import { PageState } from "../components/states/PageState";
import { useTopBar } from "../components/TopBar";
import { seenTarget } from "../lib/activityFeed";
import { cn } from "../lib/cn";
import { safeTimezone, timeFormatOf } from "../lib/date";
import { useWorkspaceParams } from "../lib/workspace";
import type { ActivitySearch } from "../router";
import { Button, Select, Skeleton } from "../ui";

/** Away for longer than this counts as a new visit, and what was new before no longer is. */
const NEW_VISIT_MS = 60_000;
const ALL_BOARDS = "all";

const ACTORS = [
  { value: undefined, label: "Everything" },
  { value: "agents", label: "Agents" },
  { value: "me", label: "Me" },
] as const;

export function ActivityPage() {
  useTopBar("Activity");
  const navigate = useNavigate();
  const actor = useRouterState({ select: (s) => (s.location.search as ActivitySearch).actor });
  const board = useRouterState({ select: (s) => (s.location.search as ActivitySearch).board });
  const filter = useMemo<ActivityFilter>(() => ({ actor, board }), [actor, board]);
  const { data: boards = [] } = useBoards();
  const { data: settings, isFetching: settingsFetching, isError: settingsFailed } = useSettings();
  const {
    data: feed,
    error,
    isFetching,
    refetch,
    isPlaceholderData,
    hasMore,
    loadMore,
    moreFailed,
  } = useActivityFeed(filter);
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const isFiltered = Boolean(actor || board);

  const setFilter = (patch: ActivitySearch) =>
    void navigate({ to: ".", search: (prev) => ({ ...prev, ...patch }), replace: true });

  const marker = settings?.personal.agentSeenAt ?? null;
  const since = useVisitStart(marker, settingsFailed || (settings !== undefined && !settingsFetching));
  const seen = useSeenMarker({ marker, enabled: !board && actor !== "me" && !isPlaceholderData, hasMore });

  // The filter the entries belong to: while another one loads, the list shown is still the old one.
  const shownFilter = feed?.filter;
  const listKey = `${shownFilter?.actor ?? ""}:${shownFilter?.board ?? ""}`;
  const lastKeyRef = useRef(listKey);
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (lastKeyRef.current === listKey) return;
    lastKeyRef.current = listKey;
    pageRef.current?.closest("main")?.scrollTo({ top: 0 });
  }, [listKey]);

  const boardValue = boards.find((b) => b.key.toLowerCase() === board?.toLowerCase() || b.id === board)?.key;

  return (
    <div ref={pageRef} className="mx-auto flex max-w-3xl flex-col pb-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
            Activity
          </h1>
          <StatusLine hasUnseen={seen.rest} onMarkAll={seen.markAll} />
        </div>
        <div className="flex items-center gap-2 max-sm:w-full">
          <fieldset className="m-0 inline-flex h-7 shrink-0 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface p-px pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:border-0 pointer-coarse:p-0 pointer-coarse:ring-1 pointer-coarse:ring-inset pointer-coarse:ring-border-strong/80">
            <legend className="sr-only">Changes by</legend>
            {ACTORS.map(({ value, label }) => (
              <button
                key={label}
                type="button"
                aria-pressed={actor === value}
                onClick={() => setFilter({ actor: value })}
                className={cn(
                  "h-6 cursor-pointer rounded-[var(--radius-sm)] px-2 text-xs transition-colors duration-100 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:rounded-[var(--radius-md)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-secondary)]",
                  actor === value
                    ? "bg-surface-active font-medium text-ink"
                    : "text-ink-secondary hover:text-ink",
                )}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <Select
            aria-label="Board"
            value={board ? (boardValue ?? board) : ALL_BOARDS}
            onValueChange={(value) => setFilter({ board: value === ALL_BOARDS ? undefined : value })}
            options={[
              { value: ALL_BOARDS, label: "All boards" },
              ...boards.map((b) => ({ value: b.key, label: b.name })),
              // A link can name a board that is archived or gone.
              ...(board && !boardValue ? [{ value: board, label: board }] : []),
            ]}
            className="w-40 max-sm:min-w-0 max-sm:flex-1 [&>span:first-child]:truncate"
          />
        </div>
      </div>

      {feed && since !== undefined ? (
        feed.entries.length === 0 ? (
          <div className="mt-6">
            <NoActivity
              filtered={isFiltered}
              onClear={() => setFilter({ actor: undefined, board: undefined })}
            />
          </div>
        ) : (
          <div
            // Dots sit in the page margin, so titles and times line up with the page's own edges.
            className={cn(
              "-mr-3 -ml-5 mt-3 transition-opacity duration-100",
              isPlaceholderData && "opacity-60",
            )}
          >
            <ActivityList
              key={listKey}
              entries={feed.entries}
              since={since}
              tz={tz}
              timeFormat={timeFormat}
              showBoard={!board}
              hasMore={hasMore}
              moreFailed={moreFailed}
              onLoadMore={loadMore}
              onShown={seen.onShown}
            />
          </div>
        )
      ) : error ? (
        <div className="mt-6">
          <PageState
            title="Could not load the activity."
            description="Trying again every few seconds."
            action={
              <Button variant="primary" loading={isFetching} onClick={() => void refetch()}>
                Try now
              </Button>
            }
          />
        </div>
      ) : (
        <div className="mt-6 space-y-5" aria-busy="true">
          <span className="sr-only">Loading…</span>
          {["a", "b", "c", "d", "e", "f"].map((key) => (
            <div key={key} className="space-y-2">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Under the title: what is not seen yet, and what the sidebar number still counts but waits on Home. */
function StatusLine({ hasUnseen, onMarkAll }: { hasUnseen: boolean; onMarkAll: (() => void) | null }) {
  const params = useWorkspaceParams();
  const unseen = useUnseen();
  const waiting = [
    unseen?.questions ? `${unseen.questions} ${unseen.questions === 1 ? "question" : "questions"}` : "",
    unseen?.reminders ? `${unseen.reminders} ${unseen.reminders === 1 ? "reminder" : "reminders"}` : "",
  ].filter(Boolean);
  const isOne = (unseen?.questions ?? 0) + (unseen?.reminders ?? 0) === 1;
  const count = hasUnseen ? (unseen?.agentChanges ?? 0) : 0;
  const linkClass =
    "cursor-pointer rounded-[var(--radius-sm)] text-accent hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-[var(--tb-hit-sm)] pointer-coarse:items-center";

  return (
    <div className="mt-0.5 flex min-h-5 flex-wrap items-center gap-x-4 text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
      {count > 0 && (
        <span>
          Agents changed {count} {count === 1 ? "task" : "tasks"}
        </span>
      )}
      {count > 0 && onMarkAll && (
        <button type="button" onClick={onMarkAll} className={linkClass}>
          Mark all seen
        </button>
      )}
      {waiting.length > 0 && (
        <Link to="/$workspaceSlug" params={params} className={linkClass}>
          {waiting.join(" and ")} {isOne ? "waits" : "wait"} on Home
        </Link>
      )}
      {count === 0 && waiting.length === 0 && <span>Every change to your tasks</span>}
    </div>
  );
}

/**
 * The seen marker as it was when this visit began, which decides what is "new" until the next one.
 * Undefined until the marker is known, so that nothing moves once entries are on screen.
 */
function useVisitStart(marker: string | null, ready: boolean): string | null | undefined {
  const [since, setSince] = useState<string | null | undefined>(undefined);
  if (since === undefined && ready) setSince(marker);
  const markerRef = useRef(marker);
  markerRef.current = marker;
  useEffect(() => {
    let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (hiddenAt !== null && Date.now() - hiddenAt > NEW_VISIT_MS) setSince(markerRef.current);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  return since;
}

/**
 * Moves the marker shared with Home once everything up to it has been on screen. Filters that hide
 * agents' changes disable it, because the marker would cover those as well.
 */
function useSeenMarker({
  marker,
  enabled,
  hasMore,
}: {
  marker: string | null;
  enabled: boolean;
  hasMore: boolean;
}) {
  const { mutate } = useMarkAgentChangesSeen();
  const unseen = useUnseen()?.agentChanges ?? 0;
  const [shown, setShown] = useState<{ entries: ActivityFeedEntry[]; range: ShownRange } | null>(null);
  const sentRef = useRef<string | null>(null);

  const target =
    enabled && unseen > 0 && shown ? seenTarget(shown.entries, marker, shown.range, !hasMore) : null;
  useEffect(() => {
    if (!target || sentRef.current === target) return;
    sentRef.current = target;
    mutate(target, {
      onError: () => {
        sentRef.current = null;
      },
    });
  }, [target, mutate]);

  const newest = enabled ? shown?.entries.find((entry) => entry.actorKind === "agent")?.id : undefined;
  return {
    onShown: useCallback(
      (entries: ActivityFeedEntry[], range: ShownRange) => setShown({ entries, range }),
      [],
    ),
    /** Unseen changes remain that are further down, or hidden by a filter. */
    rest: shown !== null && unseen > 0 && target === null,
    markAll: newest ? () => mutate(newest) : null,
  };
}
