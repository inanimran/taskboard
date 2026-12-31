import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { StaleWriteError, type Task, TaskboardApiError } from "@taskboard/client";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { currentRequestGeneration, errorMessage, isApiError } from "../../api/client";
import { useUpdateTask } from "../../api/hooks";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { queryKeys } from "../../api/keys";
import { scopeOf } from "../../api/scope";
import { useToast } from "../../ui";
import { openSession } from "./autosave";
import { moveCaret, titleUndoFrom } from "./draftState";
import { pruneExpiredDraft, useDraftKey } from "./drafts";
import { useTaskGone } from "./taskGone";

export type SaveFailure = { task: string; name: string; message: string; conflict: boolean };

/** What to tell about a text that could not be saved while nobody sees its field. */
export function saveFailureToast({ task, name, message, conflict }: SaveFailure) {
  const title = conflict
    ? `The ${name} of ${task} changed elsewhere`
    : `Could not save the ${name} of ${task}`;
  return {
    title,
    description: conflict
      ? "Open the task to choose which text to keep."
      : `${message.replace(/\.?$/, ".")} Your text is kept.`,
    variant: "danger" as const,
    group: { key: `failed:save:${name}:${task}`, title: () => title },
  };
}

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

type TitleEdit = {
  key: string;
  start: string;
  saved: string | null;
  attempt: number;
  saving: Promise<void> | null;
  recorded: boolean;
};

/** Writes the field as the page hides or closes, in a request the browser may finish after unload. */
async function saveKeepalive(qc: QueryClient, id: string, body: string): Promise<Task> {
  const scope = scopeOf(qc);
  // Nothing goes to a workspace that is out of reach; the text stays as a draft.
  if (scope.lost) return await new Promise<Task>(() => {});
  let response: Response;
  try {
    response = await fetch(`/api/v1/workspaces/${scope.id}/tasks/${encodeURIComponent(id)}`, {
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
 * Stores a keepalive answer only if the account did not change while it was in flight. A late answer
 * from the previous account must not land in the new account's cache; the saved text still counts.
 */
export function storeKeepaliveResult(
  queryClient: QueryClient,
  result: Task,
  field: "title" | "notes",
  generation: number,
): string {
  const savedText = result[field] ?? "";
  if (currentRequestGeneration() !== generation) return savedText;
  queryClient.setQueryData(queryKeys.task(result.id), result);
  queryClient.setQueryData(queryKeys.task(result.identifier), result);
  return savedText;
}

/**
 * A task's title or notes as an editable field that saves itself. Text the user hasn't changed always
 * follows the server, also while focused; changed text is only saved over the value it started from.
 */
export function useTaskText({ task, field, fieldRef, pauseMs }: TaskTextOptions) {
  const queryClient = useQueryClient();
  const updateTask = useUpdateTask();
  const gone = useTaskGone();
  const { toast, recordUndo, forgetUndo } = useToast();
  const serverValue = task[field] ?? "";
  const draftKey = useDraftKey(`${task.id}:${field}`);
  // The pane remounts per task, so a field never changes its key.
  const [session] = useState(() => {
    pruneExpiredDraft(draftKey);
    return openSession(draftKey, serverValue);
  });
  const view = useSyncExternalStore(session.subscribe, session.getView);
  const caretRef = useRef<[start: number, end: number] | null>(null);
  const editRef = useRef<TitleEdit | null>(null);
  const editSeqRef = useRef(0);

  useLayoutEffect(() => {
    const name = field === "notes" ? "description" : field;
    session.handlers = {
      label: field,
      pauseMs,
      savesOnOpen: true,
      held: gone,
      save: async (next, expected, keepalive = false) => {
        const edit = field === "title" ? editRef.current : null;
        const attempt = edit ? edit.attempt + 1 : 0;
        if (edit) edit.attempt = attempt;
        let settleSave: () => void = () => {};
        const waiting = new Promise<void>((resolve) => {
          settleSave = resolve;
        });
        if (edit) edit.saving = waiting;
        if (edit && !edit.recorded && titleUndoFrom(edit.start, next) !== null) {
          edit.recorded = true;
          recordUndo({
            key: edit.key,
            restored: `Title of ${task.identifier} restored`,
            run: async () => {
              edit.recorded = false;
              while (edit.saving !== null) await edit.saving;
              const savedTitle = titleUndoFrom(edit.start, edit.saved);
              if (savedTitle === null) return false;
              const current = findTaskInCaches(queryClient, task.id);
              if (!current) return false;
              if ((current.title ?? "").trim() !== savedTitle.trim()) {
                toast({
                  title: `Title of ${current.identifier} was changed since, so it was left alone`,
                });
                return false;
              }
              try {
                await updateTask.mutateAsync({
                  idOrKey: task.id,
                  patch: {
                    title: edit.start.trim() ? edit.start : null,
                    expected: { title: savedTitle },
                  },
                });
                return true;
              } catch (error) {
                if (!findTaskInCaches(queryClient, task.id)) return false;
                if (error instanceof StaleWriteError) {
                  toast({
                    title: `Title of ${task.identifier} was changed since, so it was left alone`,
                  });
                  return false;
                }
                if (isApiError(error) && (error.status === 0 || error.status >= 500)) {
                  return "failed";
                }
                toast({
                  title: "Could not undo",
                  description: errorMessage(error),
                  variant: "danger",
                });
                return false;
              }
            },
          });
        }
        try {
          let savedText: string;
          if (!keepalive) {
            const result = await updateTask.mutateAsync({
              idOrKey: task.id,
              patch: { [field]: next, expected: { [field]: expected } },
            });
            savedText = result[field] ?? "";
          } else {
            const body = JSON.stringify({ [field]: next, expected: { [field]: expected } });
            if (new TextEncoder().encode(body).length < KEEPALIVE_MAX_BYTES) {
              const generation = currentRequestGeneration();
              const result = await saveKeepalive(queryClient, task.id, body);
              savedText = storeKeepaliveResult(queryClient, result, field, generation);
            } else {
              const result = await updateTask.mutateAsync({
                idOrKey: task.id,
                patch: { [field]: next, expected: { [field]: expected } },
              });
              savedText = result[field] ?? "";
            }
          }
          if (edit) {
            edit.saved = titleUndoFrom(edit.start, savedText) === null ? null : savedText;
            if (edit.saved === null) {
              edit.recorded = false;
              forgetUndo(edit.key);
            }
          }
          return savedText;
        } catch (error) {
          if (edit && edit.saved === null && edit.attempt === attempt) {
            edit.recorded = false;
            forgetUndo(edit.key);
          }
          throw error;
        } finally {
          if (edit && edit.attempt === attempt) edit.saving = null;
          settleSave();
        }
      },
      currentValue: (error) =>
        error instanceof StaleWriteError && error.task ? (error.task[field] ?? "") : null,
      onFailed: ({ message, conflict, missing, visible }) => {
        // On screen, the field asks which text to keep, and the pane says that the task is gone.
        if ((conflict || missing) && visible) return;
        toast(saveFailureToast({ task: task.identifier, name, message, conflict }));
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
    const view = session.getView();
    const focused = Boolean(el && document.activeElement === el);
    const clean = focused && !view.unsaved && !view.saving && view.theirs === null;
    const before = view.text;
    const selection = focused && el ? [el.selectionStart, el.selectionEnd] : null;
    session.receive(serverValue);
    const after = session.getView().text;
    if (field === "title" && clean && editRef.current) editRef.current.start = after;
    if (!selection || after === before) return;
    const [start = 0, end = 0] = selection;
    caretRef.current = [moveCaret(before, after, start), moveCaret(before, after, end)];
  }, [session, serverValue, field, fieldRef]);

  // After the restored value above, so text typed meanwhile is saved by the usual rules.
  const wasGoneRef = useRef(gone);
  useEffect(() => {
    if (wasGoneRef.current && !gone) void session.commit();
    wasGoneRef.current = gone;
  }, [gone, session]);

  // Replacing a field's value throws its caret to the end.
  useLayoutEffect(() => {
    const caret = caretRef.current;
    caretRef.current = null;
    const el = fieldRef?.current;
    if (caret && el?.value === view.text) el.setSelectionRange(...caret);
  }, [view.text, fieldRef]);

  const onFocus = () => {
    if (field !== "title") return;
    editSeqRef.current += 1;
    editRef.current = {
      key: `title:${task.id}:${editSeqRef.current}`,
      start: session.getView().text,
      saved: null,
      attempt: 0,
      saving: null,
      recorded: false,
    };
  };

  return {
    ...view,
    error: gone ? null : view.error,
    onFocus,
    onChange: session.type,
    onBlur: session.blur,
    commit: session.commit,
    revert: session.revert,
    keepMine: session.keepMine,
    takeTheirs: session.takeTheirs,
  };
}
