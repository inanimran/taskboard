import { StaleWriteError, type Task, TaskboardApiError } from "@taskboard/client";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { queryClient } from "../../api/client";
import { useUpdateTask } from "../../api/hooks";
import { queryKeys } from "../../api/keys";
import { useToast } from "../../ui";
import { openSession } from "./autosave";
import { moveCaret } from "./draftState";
import { pruneExpiredDraft } from "./drafts";

export interface TaskTextOptions {
  task: Task;
  field: "title" | "notes";
  /** The textarea that shows the text, whose caret has to be kept when the text changes elsewhere. */
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  /** Also save after typing stops for this long. */
  pauseMs?: number;
}

/** Browsers refuse keepalive requests whose body is too large. */
const KEEPALIVE_MAX_BYTES = 60_000;

/** Writes the field as the page hides or closes, in a request the browser may finish after unload. */
async function saveKeepalive(id: string, body: string): Promise<Task> {
  let response: Response;
  try {
    response = await fetch(`/api/v1/tasks/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Taskboard": "1",
      },
      credentials: "include",
      body,
      keepalive: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network request failed";
    throw new TaskboardApiError(0, "network", message || "Network request failed");
  }
  const text = await response.text();
  let payload: unknown;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const error = (
      payload as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined
    )?.error;
    const code = typeof error?.code === "string" ? error.code : "unknown";
    const message =
      typeof error?.message === "string" ? error.message : `Request failed with status ${response.status}`;
    const details = error?.details;
    if (code === "stale_write") {
      const task = (details as { task?: unknown } | undefined)?.task;
      const current =
        task && typeof task === "object" && typeof (task as Task).id === "string"
          ? (task as Task)
          : undefined;
      if (current) throw new StaleWriteError(response.status, message, details, current);
    }
    throw new TaskboardApiError(response.status, code, message, details);
  }
  return payload as Task;
}

/**
 * A task's title or notes as an editable field that saves itself. Text the user hasn't changed always
 * follows the server, also while focused; changed text is only saved over the value it started from.
 */
export function useTaskText({ task, field, fieldRef, pauseMs }: TaskTextOptions) {
  const updateTask = useUpdateTask();
  const { toast } = useToast();
  const serverValue = task[field] ?? "";
  const draftKey = `${task.id}:${field}`;
  // The pane remounts per task, so a field never changes its key.
  const [session] = useState(() => {
    pruneExpiredDraft(draftKey);
    return openSession(draftKey, serverValue);
  });
  const view = useSyncExternalStore(session.subscribe, session.getView);
  const caretRef = useRef<[start: number, end: number] | null>(null);

  useLayoutEffect(() => {
    const name = field === "notes" ? "description" : field;
    session.handlers = {
      label: field,
      pauseMs,
      savesOnOpen: true,
      save: async (next, expected, keepalive = false) => {
        if (!keepalive) {
          const saved = await updateTask.mutateAsync({
            idOrKey: task.id,
            patch: { [field]: next, expected: { [field]: expected } },
          });
          return saved[field] ?? "";
        }
        const body = JSON.stringify({ [field]: next, expected: { [field]: expected } });
        if (new TextEncoder().encode(body).length < KEEPALIVE_MAX_BYTES) {
          const saved = await saveKeepalive(task.id, body);
          queryClient.setQueryData(queryKeys.task(saved.id), saved);
          queryClient.setQueryData(queryKeys.task(saved.identifier), saved);
          return saved[field] ?? "";
        }
        const saved = await updateTask.mutateAsync({
          idOrKey: task.id,
          patch: { [field]: next, expected: { [field]: expected } },
        });
        return saved[field] ?? "";
      },
      currentValue: (error) =>
        error instanceof StaleWriteError && error.task ? (error.task[field] ?? "") : null,
      onFailed: ({ message, conflict, visible }) => {
        // On screen, the field itself asks which text to keep.
        if (conflict && visible) return;
        const title = conflict
          ? `The ${name} of ${task.identifier} changed elsewhere`
          : `Could not save the ${name} of ${task.identifier}`;
        toast({
          title,
          description: conflict
            ? "Open the task to choose which text to keep."
            : `${message.replace(/\.?$/, ".")} Your text is kept.`,
          variant: "danger",
          group: {
            key: `failed:save:${field}:${task.id}`,
            title: () => title,
          },
        });
      },
    };
  });

  useEffect(() => session.attach(), [session]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") session.flush();
    };
    const onPageHide = () => session.flush();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [session]);

  useEffect(() => {
    const el = fieldRef?.current;
    const before = session.getView().text;
    const selection = el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : null;
    session.receive(serverValue);
    const after = session.getView().text;
    if (!selection || after === before) return;
    const [start = 0, end = 0] = selection;
    caretRef.current = [moveCaret(before, after, start), moveCaret(before, after, end)];
  }, [session, serverValue, fieldRef]);

  // Replacing a field's value throws its caret to the end.
  useLayoutEffect(() => {
    const caret = caretRef.current;
    caretRef.current = null;
    const el = fieldRef?.current;
    if (caret && el?.value === view.text) el.setSelectionRange(...caret);
  }, [view.text, fieldRef]);

  return {
    ...view,
    onChange: session.type,
    onBlur: session.blur,
    commit: session.commit,
    revert: session.revert,
    keepMine: session.keepMine,
    takeTheirs: session.takeTheirs,
  };
}
