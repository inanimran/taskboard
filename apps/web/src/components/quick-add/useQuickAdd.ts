import { useQueryClient } from "@tanstack/react-query";
import type { Label, NewTask, Task } from "@taskboard/client";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { isApiError } from "../../api/client";
import { useBoards, useCreateLabel, useSettings } from "../../api/hooks";
import { type QuickCreateVars, useLabelsOfBoards, useQuickCreateTask } from "../../api/hooks/quickAdd";
import { queryKeys } from "../../api/keys";
import { safeTimezone, timeFormatOf } from "../../lib/date";
import { parseQuickAdd } from "../../lib/quickAdd";
import { useOpenTask } from "../../lib/useOpenTask";
import { useToast } from "../../ui";
import {
  type FailedAdd,
  findFailedAdd,
  keepFailedAdd,
  resolveFailedAddOnSuccess,
  takeFailedAdd,
  useFailedAdds,
} from "./failedAdds";
import { visibleFailedAdds } from "./failedAddsLogic";

export type UseQuickAddOptions = {
  /** Where the field is, to show the adds that failed there. A locked field is its own place. */
  place?: string;
  /** Board used when the text names none. Falls back to the default board. */
  defaultBoardId?: string;
  /** Fixes board (and `stageId`) for a column's quick add; `+BOARD` tokens are ignored. */
  lockedBoardId?: string;
  stageId?: string;
  /** Position for the next task, asked for at submit time. */
  nextPosition?: () => number | undefined;
  /** Enables lazy loading of board labels when the quick-add input is active. */
  labelsEnabled?: boolean;
  /** All-day default when the text names no date: the day whose cell the field sits in. */
  defaultDue?: string;
  /** Shows failed adds from every place, so ones whose column is gone stay reachable. */
  showAllFailedAdds?: boolean;
  /** The field itself shows what was added and what failed, so no toasts. */
  quiet?: boolean;
  onCreated?: (task: Task) => void;
  /** Called right after Enter queues a task; `keepOpen` is true for Shift/Cmd/Ctrl+Enter. */
  onSubmitted?: (keepOpen: boolean) => void;
};

/**
 * State and actions behind every smart quick-add field: parses the text on each keystroke from cached
 * boards and labels (no network), creates the task in one optimistic request, and offers to create
 * an unknown `#label` on the target board.
 */
export function useQuickAdd({
  place = "",
  defaultBoardId,
  lockedBoardId,
  stageId,
  nextPosition,
  labelsEnabled = true,
  defaultDue,
  showAllFailedAdds = false,
  quiet = false,
  onCreated,
  onSubmitted,
}: UseQuickAddOptions) {
  const qc = useQueryClient();
  const { data: boards = [] } = useBoards();
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.timezone);
  const timeFormat = timeFormatOf(settings?.timeFormat);
  const boardIds = useMemo(
    () => (lockedBoardId ? [lockedBoardId] : boards.map((b) => b.id)),
    [lockedBoardId, boards],
  );
  const labels = useLabelsOfBoards(boardIds, { enabled: labelsEnabled });
  const [text, setText] = useState("");
  const [editingFailedId, setEditingFailedId] = useState<string | null>(null);
  const inFlightRef = useRef(new Set<string>());
  const create = useQuickCreateTask();
  const createLabel = useCreateLabel();
  const failedPlace = lockedBoardId ? `${lockedBoardId}:${stageId ?? ""}` : place;
  const storedFailedAdds = useFailedAdds(showAllFailedAdds ? null : failedPlace);
  const failedAdds = visibleFailedAdds(storedFailedAdds, { text, editingId: editingFailedId });
  const { openTask } = useOpenTask();
  const { toast } = useToast();

  const fallbackBoardId = defaultBoardId ?? boards.find((b) => b.isDefault)?.id ?? boards[0]?.id;
  const parsed = useMemo(
    () => parseQuickAdd(text, { tz, boards, labels, defaultBoardId: fallbackBoardId, lockedBoardId }),
    [text, tz, boards, labels, fallbackBoardId, lockedBoardId],
  );
  const board = boards.find((b) => b.id === (lockedBoardId ?? parsed.boardId ?? fallbackBoardId));

  const send = (typed: string, vars: QuickCreateVars, sourceId: string | null = null) => {
    if (sourceId) inFlightRef.current.add(sourceId);
    const finish = () => {
      if (sourceId) inFlightRef.current.delete(sourceId);
    };
    create.mutateAsync(vars).then(
      (task) => {
        finish();
        if (sourceId) {
          resolveFailedAddOnSuccess(sourceId, typed);
          setEditingFailedId((current) => (current === sourceId ? null : current));
        }
        onCreated?.(task);
        if (quiet) return;
        toast({
          title: `Created ${task.identifier}`,
          description: task.title ?? undefined,
          action: { label: "Open", onClick: () => openTask(task.identifier) },
        });
      },
      (error: unknown) => {
        finish();
        const message = isApiError(error) ? error.message : "Something went wrong.";
        const add = keepFailedAdd({ place: failedPlace, text: typed, message, vars }, sourceId);
        if (sourceId) setEditingFailedId((current) => (current === sourceId ? null : current));
        if (quiet) return;
        toast({
          title: `Could not add “${vars.input.title}”`,
          description: message,
          variant: "danger",
          action: { label: "Retry", onClick: () => retryAdd(add) },
        });
      },
    );
  };

  const retryAdd = (add: FailedAdd) => {
    if (!findFailedAdd(add.id) || inFlightRef.current.has(add.id)) return;
    send(add.text, add.vars, add.id);
  };
  /** Moves a failed text into an empty field; it stays in the failed list until it succeeds or is dropped. */
  const editAdd = (add: FailedAdd) => {
    if (text || !findFailedAdd(add.id)) return;
    setEditingFailedId(add.id);
    setText(add.text);
  };

  const submit = (): boolean => {
    if (!parsed.title || !board) return false;
    const position = nextPosition?.();
    const due = parsed.due ?? defaultDue;
    const input: NewTask & { boardId: string } = {
      title: parsed.title,
      boardId: board.id,
      ...(stageId ? { stageId } : {}),
      ...(due ? { dueAt: due } : {}),
      ...(parsed.priority ? { priority: parsed.priority } : {}),
      ...(parsed.recurrence ? { recurrence: parsed.recurrence } : {}),
      ...(parsed.labelIds.length ? { labelIds: parsed.labelIds } : {}),
      ...(position !== undefined ? { position } : {}),
    };
    const sourceId = editingFailedId;
    setEditingFailedId(null);
    setText("");
    send(text, { input, board, labels: labels.filter((l) => input.labelIds?.includes(l.id)), tz }, sourceId);
    return true;
  };

  const unknownLabel = board ? parsed.unknownLabels[0] : undefined;

  const createUnknownLabel = () => {
    if (!board || !unknownLabel || createLabel.isPending) return;
    createLabel.mutateAsync({ boardId: board.id, input: { name: unknownLabel.name } }).then(
      (label) => {
        // Seed the cache so the token resolves on this render, before the refetch lands.
        qc.setQueryData<Label[]>(queryKeys.labels(board.id), (prev) =>
          prev?.some((l) => l.id === label.id) ? prev : [...(prev ?? []), label],
        );
      },
      (error: unknown) => {
        toast({
          title: `Could not create #${unknownLabel.name}`,
          description: isApiError(error) ? error.message : undefined,
          variant: "danger",
        });
      },
    );
  };

  /** Enter creates, Shift/Cmd/Ctrl+Enter creates and keeps going, Tab creates an unknown label. */
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (submit()) onSubmitted?.(event.shiftKey || event.metaKey || event.ctrlKey);
    } else if (event.key === "Tab" && !event.shiftKey && unknownLabel) {
      event.preventDefault();
      createUnknownLabel();
    }
  };

  return {
    text,
    setText,
    parsed,
    tz,
    timeFormat,
    board,
    defaultDue,
    unknownLabel,
    creatingLabel: createLabel.isPending,
    submit,
    failedAdds,
    retryAdd,
    editAdd,
    dropAdd: (add: FailedAdd) => {
      takeFailedAdd(add.id);
      setEditingFailedId((current) => (current === add.id ? null : current));
    },
    createUnknownLabel,
    onKeyDown,
  };
}

export type QuickAdd = ReturnType<typeof useQuickAdd>;
