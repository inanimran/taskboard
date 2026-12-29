import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@taskboard/client";
import {
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { rememberMention, taskToMentionRef } from "../../lib/mentionStore";
import { detectMentionTrigger, type MentionTrigger, shouldCloseOnSpace } from "../../lib/mentions";
import { MentionMenu, useMentionCandidates } from "./MentionMenu";
import { type CaretAnchorRect, getTextareaCaretRect, insertTextareaMention } from "./textareaCaret";

export function useTextareaMentions({
  ref,
  value,
  onChangeValue,
  currentBoardId,
  currentTaskId,
}: {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChangeValue: (next: string) => void;
  currentBoardId?: string;
  currentTaskId?: string;
}) {
  const qc = useQueryClient();
  const listId = useId();
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const dismissedAtRef = useRef<number | null>(null);
  dismissedAtRef.current = dismissedAt;
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<CaretAnchorRect | null>(null);
  const composingRef = useRef(false);
  const prevQueryRef = useRef<string | null>(null);

  const syncTrigger = useCallback((el: HTMLTextAreaElement | null, text: string) => {
    if (!el || composingRef.current || document.activeElement !== el) {
      setTrigger(null);
      return;
    }
    if (el.selectionStart !== el.selectionEnd) {
      setTrigger(null);
      return;
    }
    const next = detectMentionTrigger(text, el.selectionStart);
    if (!next) {
      setTrigger(null);
      dismissedAtRef.current = null;
      setDismissedAt(null);
      return;
    }
    if (dismissedAtRef.current !== null && next.at !== dismissedAtRef.current) {
      dismissedAtRef.current = null;
      setDismissedAt(null);
    }
    setTrigger(next);
  }, []);

  // Sync trigger whenever controlled `value` updates while focused.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || document.activeElement !== el) return;
    syncTrigger(el, value);
  }, [ref, value, syncTrigger]);

  const candidateOpen = Boolean(trigger && trigger.at !== dismissedAt);
  const { tasks } = useMentionCandidates({
    open: candidateOpen,
    query: trigger?.query ?? "",
    currentBoardId,
    currentTaskId,
  });

  const closedBySpace = Boolean(trigger && shouldCloseOnSpace(trigger.query, tasks.length));
  const isOpen = candidateOpen && !closedBySpace;

  useEffect(() => {
    if (closedBySpace && trigger && dismissedAt !== trigger.at) {
      setDismissedAt(trigger.at);
    }
  }, [closedBySpace, trigger, dismissedAt]);

  // Reset highlighted row when the typed query changes, but keep it steady when server results arrive.
  const currentQuery = isOpen ? (trigger?.query ?? "") : null;
  useEffect(() => {
    if (currentQuery === prevQueryRef.current) return;
    prevQueryRef.current = currentQuery;
    setActiveTaskId(null);
  }, [currentQuery]);

  const activeIndex = useMemoActiveIndex(tasks, activeTaskId);

  const refreshAnchor = useCallback(() => {
    const el = ref.current;
    if (!el || !isOpen || !trigger) {
      setAnchorRect(null);
      return;
    }
    setAnchorRect(getTextareaCaretRect(el, trigger.at));
  }, [ref, isOpen, trigger]);

  useLayoutEffect(() => {
    refreshAnchor();
  }, [refreshAnchor]);

  // Keep the menu anchored if an ancestor container scrolls.
  useEffect(() => {
    if (!isOpen) return;
    const onScroll = () => refreshAnchor();
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [isOpen, refreshAnchor]);

  const pick = useCallback(
    (task: Task) => {
      const el = ref.current;
      if (!el || !trigger) return;
      rememberMention(qc, taskToMentionRef(task));
      const { at, end } = trigger;
      dismissedAtRef.current = at;
      setDismissedAt(at);
      setTrigger(null);
      setActiveTaskId(null);
      insertTextareaMention(el, at, end, `@${task.identifier} `, onChangeValue);
    },
    [ref, trigger, onChangeValue, qc],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (e.nativeEvent.isComposing || composingRef.current) return false;
      if (!isOpen) return false;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (trigger) setDismissedAt(trigger.at);
        return true;
      }
      if (e.key === "ArrowDown" && tasks.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const next = (activeIndex + 1) % tasks.length;
        setActiveTaskId(tasks[next]?.id ?? null);
        return true;
      }
      if (e.key === "ArrowUp" && tasks.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const next = (activeIndex - 1 + tasks.length) % tasks.length;
        setActiveTaskId(tasks[next]?.id ?? null);
        return true;
      }
      if (
        (e.key === "Enter" || e.key === "Tab") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        tasks[activeIndex]
      ) {
        e.preventDefault();
        e.stopPropagation();
        pick(tasks[activeIndex]);
        return true;
      }
      return false;
    },
    [isOpen, trigger, tasks, activeIndex, pick],
  );

  const textareaProps = {
    role: "combobox" as const,
    "aria-expanded": isOpen,
    "aria-autocomplete": "list" as const,
    "aria-haspopup": "listbox" as const,
    "aria-controls": isOpen ? listId : undefined,
    "aria-activedescendant": isOpen && tasks[activeIndex] ? `${listId}-${activeIndex}` : undefined,
    onSelect: () => syncTrigger(ref.current, ref.current?.value ?? value),
    onClick: () => syncTrigger(ref.current, ref.current?.value ?? value),
    onScroll: refreshAnchor,
    onBlur: (e: FocusEvent<HTMLTextAreaElement>) => {
      if (e.relatedTarget instanceof HTMLElement && e.relatedTarget.closest("[data-mention-menu]")) {
        return;
      }
      setTrigger(null);
      setDismissedAt(null);
    },
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: () => {
      composingRef.current = false;
      syncTrigger(ref.current, ref.current?.value ?? value);
    },
  };

  const menu = (
    <MentionMenu
      open={isOpen}
      listId={listId}
      query={trigger?.query ?? ""}
      tasks={tasks}
      activeIndex={activeIndex}
      anchorRect={anchorRect}
      currentBoardId={currentBoardId}
      onHover={(idx) => setActiveTaskId(tasks[idx]?.id ?? null)}
      onPick={pick}
    />
  );

  return { isOpen, textareaProps, handleKeyDown, menu };
}

function useMemoActiveIndex(tasks: readonly Task[], activeTaskId: string | null): number {
  if (tasks.length === 0 || !activeTaskId) return 0;
  return Math.max(
    tasks.findIndex((t) => t.id === activeTaskId),
    0,
  );
}
