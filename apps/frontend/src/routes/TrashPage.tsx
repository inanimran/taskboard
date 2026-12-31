import type { TrashItem } from "@taskboard/client";
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Columns3,
  FolderKanban,
  MessageSquare,
  Paperclip,
  RotateCcw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import { useRestoreTrash, useSettings, useTrash } from "../api/hooks";
import { describeActor } from "../components/board/TaskMeta";
import { PageState } from "../components/states/PageState";
import { useTopBar } from "../components/TopBar";
import { cn } from "../lib/cn";
import { formatDateTime, formatRelativeTime, safeTimezone, timeFormatOf } from "../lib/date";
import { Badge, Button, Spinner, useToast } from "../ui";

const PAGE_SIZE = 25;

const TYPE_META: Record<TrashItem["type"], { label: string; icon: typeof FolderKanban }> = {
  board: { label: "Board", icon: FolderKanban },
  stage: { label: "Stage", icon: Columns3 },
  task: { label: "Task", icon: CheckSquare },
  comment: { label: "Comment", icon: MessageSquare },
  attachment: { label: "Attachment", icon: Paperclip },
};

export function TrashPage() {
  useTopBar("Trash");
  const [page, setPage] = useState(0);
  const [typeFilter, setTypeFilter] = useState<TrashItem["type"] | undefined>(undefined);

  const offset = page * PAGE_SIZE;
  const { data, isLoading, error, refetch, isFetching } = useTrash({
    limit: PAGE_SIZE,
    offset,
    ...(typeFilter ? { type: typeFilter } : {}),
  });
  const restoreTrash = useRestoreTrash();
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const { toast } = useToast();
  const notifiedRefreshRef = useRef<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const refreshError =
    data && isApiError(error) && error.status !== 0 && error.status !== 401 && error.status !== 404
      ? error
      : null;
  useEffect(() => {
    if (!refreshError || !data) {
      notifiedRefreshRef.current = null;
      return;
    }
    const message = errorMessage(refreshError);
    const signature = `${refreshError.status}:${message}`;
    if (notifiedRefreshRef.current === signature) return;
    notifiedRefreshRef.current = signature;
    toast({
      title: "Could not refresh trash",
      description: message,
      variant: "danger",
      action: { label: "Try again", onClick: () => void refetch() },
    });
  }, [refreshError, data, toast, refetch]);

  const total = data?.total ?? 0;
  const items = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const handleRestore = async (item: TrashItem) => {
    setRestoringId(item.batchId);
    try {
      await restoreTrash.mutateAsync(item.batchId);
      toast({ title: `Restored ${item.label}`, variant: "success" });
    } catch (err) {
      toast({
        title: "Could not restore item",
        description: errorMessage(err, "Failed to restore from trash."),
        variant: "danger",
        group: {
          key: "failed:restore-trash",
          title: (count) => `Could not restore ${count} items`,
        },
      });
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
            Trash
          </h1>
          <p className="mt-0.5 text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
            Items in Trash are permanently purged after 30 days.
          </p>
        </div>
        {data && (
          <span className="text-xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {data.total} {data.total === 1 ? "item" : "items"}
          </span>
        )}
      </div>

      <fieldset className="m-0 inline-flex h-7 min-w-0 max-w-full shrink-0 self-start overflow-x-auto rounded-[var(--radius-md)] border border-border-strong/80 bg-surface p-px [scrollbar-width:none] pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:border-0 pointer-coarse:p-0 pointer-coarse:ring-1 pointer-coarse:ring-inset pointer-coarse:ring-border-strong/80">
        <legend className="sr-only">Filter trash by type</legend>
        {(
          [
            { value: undefined, label: "All" },
            { value: "task", label: "Tasks" },
            { value: "board", label: "Boards" },
            { value: "stage", label: "Stages" },
            { value: "comment", label: "Comments" },
            { value: "attachment", label: "Attachments" },
          ] as const
        ).map((tab) => {
          const active = typeFilter === tab.value;
          return (
            <button
              key={tab.label}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setTypeFilter(tab.value);
                setPage(0);
              }}
              className={cn(
                "h-6 shrink-0 cursor-pointer rounded-[var(--radius-sm)] px-2 text-xs transition-colors duration-100 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:min-w-[var(--tb-control-h)] pointer-coarse:rounded-[var(--radius-md)] pointer-coarse:px-2.5 pointer-coarse:text-[length:var(--tb-text-secondary)]",
                active ? "bg-surface-active font-medium text-ink" : "text-ink-secondary hover:text-ink",
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </fieldset>

      {isLoading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-ink-secondary">
          <Spinner size="sm" />
          <span>Loading trash…</span>
        </div>
      ) : error && !data ? (
        <PageState
          title="Could not load Trash."
          description="The server did not answer as expected."
          action={
            <Button variant="secondary" loading={isFetching} onClick={() => void refetch()}>
              Try again
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <PageState
          title={typeFilter ? `No deleted ${typeFilter}s` : "Trash is empty"}
          description="Deleted boards, stages, tasks, and comments will appear here for 30 days before permanent removal."
        />
      ) : (
        <div className="space-y-4">
          <ul className="divide-y divide-border rounded-[var(--radius-lg)] border border-border bg-surface">
            {items.map((item) => {
              const meta = TYPE_META[item.type];
              const Icon = meta.icon;
              const actor = item.deletedBy ? describeActor(item.deletedBy) : null;
              const deletedBy = actor ? `${actor.name}${actor.agent ? " (agent)" : ""}` : "someone";
              return (
                <li
                  key={item.batchId}
                  className="flex items-start justify-between gap-3 px-3 py-2 text-sm sm:items-center pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink" title={item.label}>
                        {item.label}
                      </span>
                      <TrashItemContext item={item} />
                      <span
                        className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink-muted sm:hidden pointer-coarse:text-[length:var(--tb-text-secondary)]"
                        title={formatDateTime(item.deletedAt, tz, timeFormat)}
                      >
                        {item.type === "comment" && item.boardName && (
                          <>
                            <span className="min-w-0 truncate">{item.boardName}</span>
                            <span className="shrink-0" aria-hidden="true">
                              ·
                            </span>
                          </>
                        )}
                        <span className="shrink-0">Deleted {formatRelativeTime(item.deletedAt)}</span>
                      </span>
                    </div>
                    <span className="mt-0.5 hidden shrink-0 sm:inline-flex">
                      <Badge variant="neutral">{meta.label}</Badge>
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className="hidden text-xs text-ink-muted sm:inline pointer-coarse:text-[length:var(--tb-text-secondary)]"
                      title={formatDateTime(item.deletedAt, tz, timeFormat)}
                    >
                      Deleted {formatRelativeTime(item.deletedAt)}
                    </span>
                    {item.canRestore ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={restoringId === item.batchId}
                        onClick={() => void handleRestore(item)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Restore</span>
                      </Button>
                    ) : (
                      <span
                        className="max-w-36 truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
                        title={`Deleted by ${deletedBy}`}
                      >
                        Deleted by {deletedBy}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {total > PAGE_SIZE && (
            <div className="flex items-center justify-between text-xs text-ink-secondary">
              <span>
                Showing {offset + 1}–{Math.min(offset + items.length, total)} of {total}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Previous</span>
                </Button>
                <span className="px-2 tabular-nums">
                  Page {page + 1} of {totalPages}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={offset + items.length >= total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The board a deleted item belongs to, and for a comment its task. A deleted board belongs nowhere. */
function TrashItemContext({ item: { type, identifier, taskTitle, boardName } }: { item: TrashItem }) {
  const isComment = type === "comment";
  const onTask = isComment ? [identifier, taskTitle].filter(Boolean).join(" ") : "";
  const full = [onTask ? `on ${onTask}` : identifier, boardName].filter(Boolean).join(" · ");
  if (!full) return null;
  return (
    <span
      className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
      title={full}
    >
      {isComment && onTask && <span className="shrink-0">on</span>}
      {identifier && (
        <span className={cn("shrink-0 tabular-nums", isComment && "text-ink-secondary")}>{identifier}</span>
      )}
      {isComment && taskTitle && <span className="min-w-0 truncate">{taskTitle}</span>}
      {boardName && (
        // On a phone the board of a comment has the next line, beside the time, so its task keeps this one.
        <span
          className={cn(
            "min-w-0 items-center gap-1.5",
            isComment ? "hidden max-w-44 shrink-0 sm:flex" : "flex",
          )}
        >
          {(identifier || onTask) && <span aria-hidden="true">·</span>}
          <span className="min-w-0 truncate">{boardName}</span>
        </span>
      )}
    </span>
  );
}
