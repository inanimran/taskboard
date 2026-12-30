import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@taskboard/client";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useActivity,
  useBoard,
  useBoards,
  useLabels,
  useLatestComments,
  useMe,
  useSettings,
  useStages,
  useUsers,
} from "../../api/hooks";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { formatDateTime, safeTimezone, timeFormatOf } from "../../lib/date";
import { useOpenTask } from "../../lib/useOpenTask";
import { useWorkspaceRole } from "../../lib/workspace";
import { Button } from "../../ui";
import { describeActor } from "../board/TaskMeta";
import { useNow } from "../board/useNow";
import { ActorIcon, ChangeSummary } from "../history/ChangeSummary";
import { CommentItem } from "./CommentItem";
import { useNotArrived } from "./commentSends";
import {
  buildHistory,
  type ChangeGroup,
  type HistoryNames,
  historyTime,
  type MentionHistoryItem,
  mentionPreposition,
} from "./history";
import { LostCommentEdits } from "./LostCommentEdits";
import { SendingComment } from "./SendingComment";

/** Entries of the change log to start with, and to add with each "Show earlier". */
export const HISTORY_PAGE = 50;
/** The most the server sends at once. */
const ENTRIES_MAX = 500;
const TITLE_MAX = 60;

function scrollPaneToElement(scroller: HTMLElement, target: HTMLElement, preferCenter: boolean): void {
  const rect = target.getBoundingClientRect();
  const sRect = scroller.getBoundingClientRect();
  const offset = preferCenter ? Math.max(24, (sRect.height - rect.height) / 3) : 24;
  const top = scroller.scrollTop + (rect.top - sRect.top) - offset;
  scroller.scrollTop = Math.max(0, top);
}

export function HistorySection({
  task,
  commentId,
  isPlaceholderData = false,
}: {
  task: Task;
  commentId?: string;
  isPlaceholderData?: boolean;
}) {
  const qc = useQueryClient();
  const { openTask } = useOpenTask();
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const [settledCommentId, setSettledCommentId] = useState<string | null>(null);
  const [missingCommentId, setMissingCommentId] = useState<string | null>(null);
  const activity = useActivity({ taskId: task.id, limit, offset: 0 });
  const {
    comments,
    isComplete,
    isError: commentsFailed,
    refetch: refetchComments,
  } = useLatestComments(task.id);

  const { data: stages = [] } = useStages(task.boardId);
  const { data: labels = [] } = useLabels(task.boardId);
  const { data: boards = [] } = useBoards();
  const { data: board } = useBoard(task.boardId);
  const boardArchived = Boolean(board?.archivedAt);
  const { data: me } = useMe();
  const ownRole = useWorkspaceRole();
  const { data: directory = [] } = useUsers();
  const rolesByUser = useMemo(
    () =>
      new Map(directory.map((user) => [user.id, "role" in user && user.role ? user.role : null] as const)),
    [directory],
  );
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const now = useNow();

  const entries = activity.data;
  const hasEarlier = Boolean(entries && entries.length >= limit && limit < ENTRIES_MAX);
  const items = useMemo(
    () => (entries && comments ? buildHistory(entries, comments, hasEarlier) : undefined),
    [entries, comments, hasEarlier],
  );
  const names = useMemo<HistoryNames>(() => {
    const related = new Map([...task.dependsOn, ...task.requiredBy].map((dep) => [dep.id, dep.identifier]));
    return {
      stage: (id) => stages.find((stage) => stage.id === id)?.name,
      board: (id) => boards.find((board) => board.id === id)?.name,
      label: (id) => labels.find((label) => label.id === id)?.name,
      task: (id) => related.get(id) ?? findTaskInCaches(qc, id)?.identifier,
      user: (id) => directory.find((user) => user.id === id)?.username,
      tz,
      timeFormat,
    };
  }, [qc, task.dependsOn, task.requiredBy, stages, boards, labels, directory, tz, timeFormat]);

  // Earlier items appear above; what was on screen stays there.
  const sectionRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const heldRef = useRef<{ el: Element; top: number } | null>(null);
  const handledJumpRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const held = heldRef.current;
    if (!held || !items || activity.isPlaceholderData) return;
    heldRef.current = null;
    const scroller = listRef.current?.closest("[data-pane-scroll]");
    if (scroller && held.el.isConnected) {
      scroller.scrollTop += held.el.getBoundingClientRect().top - held.top;
    }
  }, [items, activity.isPlaceholderData]);
  const showEarlier = () => {
    const el = listRef.current?.querySelector("li:nth-of-type(2)") ?? listRef.current?.firstElementChild;
    if (el) heldRef.current = { el, top: el.getBoundingClientRect().top };
    setLimit((current) => Math.min(ENTRIES_MAX, current === HISTORY_PAGE ? 200 : ENTRIES_MAX));
  };

  // Clear stale jump state when the target comment changes or disappears from the URL.
  useEffect(() => {
    if (!commentId) {
      handledJumpRef.current = null;
      setMissingCommentId(null);
      setSettledCommentId(null);
      return;
    }
    const key = `${task.id}:${commentId}`;
    if (handledJumpRef.current && handledJumpRef.current !== key) {
      handledJumpRef.current = null;
      setMissingCommentId(null);
    }
  }, [task.id, commentId]);

  // Expand folded history, scroll to the requested comment, tint it once, or calmly say it was deleted.
  useEffect(() => {
    if (!commentId || !items || !comments || isPlaceholderData) return;
    const jumpKey = `${task.id}:${commentId}`;
    const inItems = items.some((item) => item.kind === "comment" && item.id === commentId);

    if (!inItems) {
      const inComments = comments.some((c) => c.id === commentId);
      if (hasEarlier && (inComments || limit < ENTRIES_MAX)) {
        setLimit(ENTRIES_MAX);
        return;
      }
      if (activity.isPlaceholderData) return;
      if (isComplete && !inComments) {
        setMissingCommentId(commentId);
        if (handledJumpRef.current !== `${jumpKey}:missing`) {
          handledJumpRef.current = `${jumpKey}:missing`;
          const section = sectionRef.current;
          const scroller = section?.closest<HTMLElement>("[data-pane-scroll]");
          if (section && scroller) {
            requestAnimationFrame(() => scrollPaneToElement(scroller, section, false));
          }
        }
      }
      return;
    }

    setMissingCommentId(null);
    if (handledJumpRef.current === jumpKey) return;
    handledJumpRef.current = jumpKey;

    const list = listRef.current;
    const target = list?.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(commentId)}"]`);
    const scroller = list?.closest<HTMLElement>("[data-pane-scroll]");
    if (!target || !scroller) return;

    let cancelled = false;
    let userScrolled = false;
    const cancelFollow = () => {
      userScrolled = true;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(e.key)) {
        userScrolled = true;
      }
    };
    scroller.addEventListener("wheel", cancelFollow, { passive: true, once: true });
    scroller.addEventListener("touchstart", cancelFollow, { passive: true, once: true });
    scroller.addEventListener("pointerdown", cancelFollow, { passive: true, once: true });
    scroller.addEventListener("keydown", onKeyDown, { passive: true, once: true });

    const scrollNow = () => {
      if (cancelled || userScrolled || !target.isConnected) return;
      scrollPaneToElement(scroller, target, true);
    };

    const raf = requestAnimationFrame(() => {
      scrollNow();
      if (!cancelled) setSettledCommentId(commentId);
    });

    // Keep the comment aligned if notes or subtasks finish sizing right after open, unless the user scrolls.
    const content = scroller.firstElementChild;
    const observer = content && typeof ResizeObserver !== "undefined" ? new ResizeObserver(scrollNow) : null;
    if (observer && content) observer.observe(content);
    const stopFollowTimer = window.setTimeout(() => observer?.disconnect(), 450);
    const clearTintTimer = window.setTimeout(() => {
      setSettledCommentId((current) => (current === commentId ? null : current));
    }, 750);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(stopFollowTimer);
      window.clearTimeout(clearTintTimer);
      observer?.disconnect();
      scroller.removeEventListener("wheel", cancelFollow);
      scroller.removeEventListener("touchstart", cancelFollow);
      scroller.removeEventListener("pointerdown", cancelFollow);
      scroller.removeEventListener("keydown", onKeyDown);
    };
  }, [
    task.id,
    commentId,
    items,
    comments,
    hasEarlier,
    limit,
    isComplete,
    isPlaceholderData,
    activity.isPlaceholderData,
  ]);

  const sending = useNotArrived(task.id, comments, me?.user?.id);
  const onTheirWay = sending.map((message) => (
    <SendingComment key={message.id} taskId={task.id} message={message} />
  ));

  if (!items && (activity.isError || commentsFailed)) {
    return (
      <section aria-label="History" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">History</h3>
        <div className="flex items-center gap-2 text-xs text-ink-secondary">
          <span>Could not load the history.</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void activity.refetch();
              void refetchComments();
            }}
          >
            Retry
          </Button>
        </div>
        {sending.length > 0 && <ul className="space-y-2">{onTheirWay}</ul>}
      </section>
    );
  }
  if (!items && sending.length === 0) return null;

  return (
    <section ref={sectionRef} aria-label="History" className="space-y-2">
      <div className="flex h-6 items-center justify-between gap-2 pointer-coarse:h-auto pointer-coarse:min-h-[var(--tb-control-h)]">
        <h3 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
          History
        </h3>
        {hasEarlier && (
          <Button
            size="sm"
            variant="ghost"
            loading={activity.isPlaceholderData}
            onClick={showEarlier}
            className="-mr-2"
          >
            Show earlier
          </Button>
        )}
      </div>
      {missingCommentId && (
        <div
          role="status"
          className="tb-fade-in flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle px-2.5 py-1.5 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]"
        >
          <span>That comment was deleted or is no longer on this task.</span>
          <button
            type="button"
            onClick={() => setMissingCommentId(null)}
            className="shrink-0 cursor-pointer rounded-[var(--radius-sm)] px-1 text-ink-muted hover:text-ink pointer-coarse:min-h-[var(--tb-hit-sm)] pointer-coarse:px-2"
          >
            Dismiss
          </button>
        </div>
      )}
      <ul ref={listRef} className="space-y-2">
        {items?.map((item) =>
          item.kind === "comment" ? (
            <CommentItem
              key={item.id}
              taskId={task.id}
              taskIdentifier={task.identifier}
              boardId={task.boardId}
              comment={item.comment}
              boardArchived={boardArchived}
              ownUsername={me?.user?.username}
              ownUserId={me?.user?.id}
              ownRole={ownRole}
              assignee={task.assignee}
              users={directory}
              authorRole={
                item.comment.authorUserId
                  ? (rolesByUser.get(item.comment.authorUserId) ?? undefined)
                  : undefined
              }
              time={historyTime(item.at, tz, now, timeFormat)}
              timeTitle={formatDateTime(item.at, tz, timeFormat)}
              settled={settledCommentId === item.id}
            />
          ) : item.kind === "mention" ? (
            <MentionTimelineItem
              key={item.id}
              item={item}
              time={historyTime(item.at, tz, now, timeFormat)}
              timeTitle={formatDateTime(item.at, tz, timeFormat)}
              onOpen={() =>
                openTask(item.identifier, {
                  replace: false,
                  comment: item.sourceKind === "comment" ? (item.commentId ?? undefined) : undefined,
                })
              }
            />
          ) : (
            <ChangesItem
              key={item.id}
              group={item}
              names={names}
              taskId={task.id}
              time={historyTime(item.at, tz, now, timeFormat)}
              timeTitle={formatDateTime(item.at, tz, timeFormat)}
            />
          ),
        )}
        {onTheirWay}
      </ul>
      {comments && isComplete && <LostCommentEdits taskId={task.id} comments={comments} />}
    </section>
  );
}

function shortenTimelineTitle(title: string | null): string {
  const clean = (title ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > TITLE_MAX ? `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…` : clean;
}

const MentionTimelineItem = memo(function MentionTimelineItem({
  item,
  time,
  timeTitle,
  onOpen,
}: {
  item: MentionHistoryItem;
  time: string;
  timeTitle: string;
  onOpen: () => void;
}) {
  const { agent, name } = item.actor ? describeActor(item.actor) : { agent: false, name: "Taskboard" };
  const shortTitle = shortenTimelineTitle(item.title);
  const fullLabel = item.title?.trim() ? `${item.identifier} ${item.title.trim()}` : item.identifier;
  const preposition = mentionPreposition(item);

  return (
    <li
      data-mention-event={item.id}
      className="flex gap-2 text-xs leading-5 text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]"
    >
      <ActorIcon agent={agent} />
      <div className="min-w-0 flex-1">
        <div className="flex gap-3">
          <p className="min-w-0 flex-1 break-words">
            {name} mentioned this {preposition}
            {item.sourceTaskDeleted ? (
              <span className="text-ink-muted" title="Task is in the trash">
                <span className="tabular-nums">{item.identifier}</span>
                {shortTitle ? ` ${shortTitle}` : ""}
              </span>
            ) : (
              <button
                type="button"
                onClick={onOpen}
                title={fullLabel}
                className="inline cursor-pointer rounded-[var(--radius-sm)] text-left text-ink underline decoration-border-strong underline-offset-2 transition-colors duration-100 hover:decoration-ink-muted"
              >
                <span className="tabular-nums">{item.identifier}</span>
                {shortTitle ? ` ${shortTitle}` : ""}
              </button>
            )}
          </p>
          <span className="shrink-0 text-ink-muted tabular-nums" title={timeTitle}>
            {time}
          </span>
        </div>
      </div>
    </li>
  );
});

const ChangesItem = memo(function ChangesItem({
  group,
  names,
  taskId,
  time,
  timeTitle,
}: {
  group: ChangeGroup;
  names: HistoryNames;
  taskId: string;
  time: string;
  timeTitle: string;
}) {
  const { agent, name } = group.actor ? describeActor(group.actor) : { agent: false, name: "Taskboard" };
  return (
    <li className="flex gap-2 text-xs leading-5 text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
      <ActorIcon agent={agent} />
      <ChangeSummary
        name={name}
        changes={group.changes}
        names={names}
        taskId={taskId}
        aside={
          <span className="shrink-0 text-ink-muted tabular-nums" title={timeTitle}>
            {time}
          </span>
        }
      />
    </li>
  );
});
