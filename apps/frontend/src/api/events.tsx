import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { BoardProperty, SubscribeStatus, TaskboardEvent } from "@taskboard/client";
import { useEffect, useRef, useState } from "react";
import { retryUnsavedDrafts } from "../components/task-pane/autosave";
import { noteMotion } from "../lib/motion";
import { useToast } from "../ui";
import { api, errorMessage, isApiError, setLiveUpdates, signOutLocally } from "./client";
import { eventFlushDelay } from "./eventBatching";
import {
  accountEventQueryKeys,
  boardEventChangesDefault,
  boardEventPlan,
  type EventQueryPlan,
  settingEventPlan,
  taskAttentionQueryKeys,
  userEventQueryKeys,
} from "./eventEffects";
import { confirmReminders } from "./hooks/home";
import { dropDeletedTask, findTaskInCaches, mentionsTask, resolveBoardKeys } from "./hooks/taskCaches";
import { noteForeignChange } from "./hooks/taskWrites";
import { queryKeys } from "./keys";
import { isOwnEcho } from "./ownEvents";

/** A stream that took longer than this to open may have missed changes made after the first load. */
const SLOW_OPEN_MS = 2000;

export type EventStreamStatus = SubscribeStatus;

export function useEventStream(enabled = true): EventStreamStatus {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const [status, setStatus] = useState<EventStreamStatus>("open");

  useEffect(() => {
    if (!enabled) {
      setStatus("open");
      return;
    }

    const pendingKeys = new Map<string, readonly unknown[]>();
    const pendingTaskIds = new Set<string>();
    /** Boards whose tasks came, went or completed, or changed in some way that affects them all. */
    const pendingTaskBoards = new Set<string | null>();
    let pendingComments = false;
    let pendingResync = false;
    const pendingBoardDetailIds = new Set<string>();
    let pendingAllBoardDetails = false;
    let pendingBoardCards = false;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let lastFlushAt: number | null = null;
    let closedHandled = false;
    let disposed = false;
    let openedOnce = false;
    let disconnected = false;
    const startedAt = Date.now();

    const flush = () => {
      flushTimer = undefined;
      lastFlushAt = Date.now();
      const keys = [...pendingKeys.values()];
      const taskIds = new Set(pendingTaskIds);
      const taskBoards = new Set(pendingTaskBoards);
      const [comments, resync] = [pendingComments, pendingResync];
      const boardDetailIds = new Set(pendingBoardDetailIds);
      const allBoardDetails = pendingAllBoardDetails;
      const boardCards = pendingBoardCards;
      pendingKeys.clear();
      pendingTaskIds.clear();
      pendingTaskBoards.clear();
      pendingBoardDetailIds.clear();
      pendingAllBoardDetails = false;
      pendingBoardCards = false;
      pendingComments = pendingResync = false;
      if (resync) {
        void qc.invalidateQueries({ refetchType: "active" });
        return;
      }
      // One pass over the cache, so overlapping keys never refetch the same query twice.
      void qc.invalidateQueries({
        predicate: ({ queryKey, state }) => {
          if (keys.some((key) => key.every((part, i) => part === queryKey[i]))) return true;
          if (allBoardDetails && queryKey[0] === "board" && queryKey.length === 2) return true;
          if (
            boardDetailIds.size > 0 &&
            queryKey[0] === "board" &&
            queryKey.length === 2 &&
            boardDetailIds.has(String(queryKey[1]))
          ) {
            return true;
          }
          if (boardCards && queryKey[0] === "board" && queryKey[2] === "cards") return true;
          if (taskIds.size > 0 && mentionsTask(state.data, taskIds)) return true;
          if (queryKey[0] !== "task") return false;
          if (queryKey[2] === "comments") return comments;
          if (taskIds.has(String(queryKey[1]))) return true;
          if (taskBoards.size > 0 && queryKey[2] !== "breadcrumb") {
            const boardId = findTaskInCaches(qc, String(queryKey[1]))?.boardId;
            if (!boardId || taskBoards.has(boardId)) return true;
          }
          const held = [state.data].flat() as Array<{ id?: string } | null | undefined>;
          return held.some((item) => item?.id !== undefined && taskIds.has(item.id));
        },
      });
    };

    const scheduleFlush = () => {
      if (flushTimer !== undefined) return;
      flushTimer = setTimeout(flush, eventFlushDelay(Date.now(), lastFlushAt));
    };

    const enqueue = (...queryKeysToRefresh: Array<readonly unknown[]>) => {
      for (const key of queryKeysToRefresh) pendingKeys.set(JSON.stringify(key), key);
      scheduleFlush();
    };

    const applyPlan = (plan: EventQueryPlan) => {
      if (plan.keys.length > 0) enqueue(...plan.keys);
      for (const id of plan.boardDetailIds ?? []) pendingBoardDetailIds.add(id);
      if (plan.allBoardDetails) pendingAllBoardDetails = true;
      if (plan.boardCards) pendingBoardCards = true;
      if (plan.keys.length === 0) scheduleFlush();
    };

    const handleClosed = async () => {
      if (closedHandled || disposed) return;
      closedHandled = true;
      let unauthorized = false;
      try {
        const me = await api.auth.me();
        if (!me.user && !me.token) unauthorized = true;
      } catch (err) {
        if (isApiError(err) && err.status === 401) unauthorized = true;
      }
      if (disposed || !unauthorized) return;
      signOutLocally();
      toastRef.current({
        title: "Session expired",
        description: "Please sign in again.",
        variant: "danger",
      });
      void navigateRef.current({ to: "/login", replace: true });
    };

    const handleStatus = (nextStatus: SubscribeStatus) => {
      setStatus(nextStatus);
      setLiveUpdates(nextStatus === "open");
      if (nextStatus === "open") {
        closedHandled = false;
        // Later openings come with their own resync event.
        if (!openedOnce && Date.now() - startedAt > SLOW_OPEN_MS) handleEvent({ type: "resync" });
        openedOnce = true;
        if (disconnected) retryUnsavedDrafts("notes");
        disconnected = false;
      } else {
        disconnected = true;
        if (nextStatus === "closed") void handleClosed();
      }
    };

    const handleEvent = (event: TaskboardEvent) => {
      if ("type" in event) {
        if (event.type === "resync") {
          pendingResync = true;
          noteForeignChange();
          scheduleFlush();
          return;
        }
        if (event.type === "reminder") {
          const task = event.task;
          enqueue(queryKeys.home(), queryKeys.activityUnseen);
          toastRef.current({
            id: `reminder:${task.id}`,
            title: task.title ?? "Untitled task",
            description: "Reminder",
            // Letting it pass confirms nothing: the reminder stays on Home until "Got it".
            duration: 20_000,
            group: { key: "reminder", title: (count) => `${count} reminders` },
            action: {
              label: "Got it",
              onClick: () =>
                void confirmReminders(qc, [task.id]).catch((error: unknown) =>
                  toastRef.current({
                    title: "Could not confirm the reminder",
                    description: errorMessage(error),
                    variant: "danger",
                    group: {
                      key: "failed:reminder-confirm",
                      title: (count) => `Could not confirm ${count} reminders`,
                    },
                  }),
                ),
            },
            secondaryAction: {
              label: "Open",
              onClick: () => {
                void navigateRef.current({
                  to: "/boards/$boardId",
                  params: { boardId: task.boardId },
                  search: { task: task.identifier },
                });
              },
            },
          });
        }
        return;
      }

      if (isOwnEcho(event)) return;

      const { entity, id, action, boardId, fromBoardId } = event;
      const accountKeys = accountEventQueryKeys(entity);
      if (accountKeys) {
        enqueue(...accountKeys);
        if (entity === "user") {
          const extra = userEventQueryKeys(action);
          if (extra) enqueue(...extra);
        }
        return;
      }

      if (entity === "task") {
        const attention = taskAttentionQueryKeys(action);
        if (attention) {
          enqueue(...attention);
          return;
        }
      }
      if (entity === "comment") {
        pendingComments = true;
        enqueue(queryKeys.trash(), queryKeys.activity(), queryKeys.agentChanges);
        // A question or its answer changes "Needs you" on Home and the mark on cards.
        enqueue(queryKeys.home(), queryKeys.tasks());
        if (boardId) enqueue(...resolveBoardKeys(qc, boardId).map((key) => queryKeys.boardCards(key)));
        return;
      }

      if (entity === "setting") {
        const plan = settingEventPlan(id, action);
        if (plan) applyPlan(plan);
        else enqueue(queryKeys.settings);
        return;
      }

      if (entity === "board") {
        const plan = boardEventPlan(id, action);
        if (plan) {
          applyPlan(plan);
          return;
        }
        // Archiving or deleting the default board changes which board settings report as default.
        if (boardEventChangesDefault(action)) enqueue(queryKeys.settings);
      }

      // Only an edit of one task leaves the others alone; anything else can change their fields.
      noteForeignChange(entity === "task" && action === "updated" ? id : undefined);
      const boardKeys = [...new Set([entity === "board" ? id : boardId, fromBoardId])].flatMap((key) =>
        key ? resolveBoardKeys(qc, key) : [],
      );
      enqueue(queryKeys.boards(), queryKeys.trash(), queryKeys.activity(), queryKeys.agentChanges);

      if (entity === "task") {
        pendingTaskIds.add(id);
        // Tasks that only got new numbers around a moved one didn't change for anyone.
        if (action !== "reordered") noteMotion(id, action === "completed" ? "complete" : "agent");
        // Lists that aren't on screen are only refetched when opened, and search reads them before that.
        const deleted = action === "deleted" ? findTaskInCaches(qc, id) : undefined;
        if (deleted) dropDeletedTask(qc, deleted);
        // A task that comes, goes or completes also changes its parent's list and progress.
        if (action !== "updated" && action !== "reordered") {
          pendingTaskBoards.add(boardId);
          if (fromBoardId) pendingTaskBoards.add(fromBoardId);
        }
        enqueue(queryKeys.tasks(), queryKeys.home(), queryKeys.calendar(), queryKeys.activityUnseen);
        enqueue(...boardKeys.map((key) => queryKeys.boardCards(key)));
        // Open-task counts on People stay fresh while that page is open, elsewhere they just turn stale.
        void qc.invalidateQueries({
          queryKey: queryKeys.users,
          refetchType:
            typeof window !== "undefined" && window.location.pathname === "/settings/people"
              ? "active"
              : "none",
        });
        return;
      }

      enqueue(...boardKeys.map((key) => queryKeys.board(key)));
      if (entity === "property") {
        // Gone at once, so a board filtered or sorted by it doesn't ask the server for it again.
        if (action === "deleted") {
          for (const key of boardKeys) {
            qc.setQueryData<BoardProperty[]>(queryKeys.properties(key), (list) =>
              list?.filter((property) => property.id !== id),
            );
            // Taking one out says nothing about the rest, so the list stays as old as it was.
            void qc.invalidateQueries({ queryKey: queryKeys.properties(key), refetchType: "none" });
          }
        }
        enqueue(...boardKeys.map((key) => queryKeys.properties(key)));
        if (action === "updated" || action === "deleted") {
          if (boardId) pendingTaskBoards.add(boardId);
          enqueue(...boardKeys.map((key) => queryKeys.boardCards(key)));
        }
        return;
      }
      // Labels are part of every task that has them, and a board's key of its tasks' identifiers.
      if (entity === "label" || entity === "board") {
        pendingTaskBoards.add(boardId);
        enqueue(queryKeys.home(), queryKeys.calendar());
      }
    };

    const onOnline = () => retryUnsavedDrafts("notes");
    window.addEventListener("online", onOnline);
    const unsubscribe = api.subscribe(handleEvent, { onStatus: handleStatus });
    return () => {
      disposed = true;
      window.removeEventListener("online", onOnline);
      if (flushTimer !== undefined) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      setLiveUpdates(false);
      unsubscribe();
    };
  }, [enabled, qc]);

  return status;
}
