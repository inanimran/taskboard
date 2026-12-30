import { useQueryClient } from "@tanstack/react-query";
import { type Label, type NewTask, StaleWriteError, type Task } from "@taskboard/client";
import { type KeyboardEvent, useCallback, useMemo, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import {
  useArchivedBoards,
  useBoard,
  useBoards,
  useCreateLabel,
  useMe,
  useSettings,
  useUsers,
} from "../../api/hooks";
import { type QuickCreateVars, useLabelsOfBoards, useQuickCreateTask } from "../../api/hooks/quickAdd";
import { IDEMPOTENCY_GONE_MESSAGE } from "../../api/idempotency";
import { queryKeys } from "../../api/keys";
import { randomId } from "../../api/ownEvents";
import { apiOf } from "../../api/scope";
import { isMultiUser } from "../../lib/assigning";
import { safeTimezone, timeFormatOf } from "../../lib/date";
import { duePhrases, movePlain, type PlainDate, parseQuickAdd } from "../../lib/quickAdd";
import { useOpenTask } from "../../lib/useOpenTask";
import { useToast } from "../../ui";
import { type FailedAdd, retryVars, useFailedAddStore, useFailedAdds } from "./failedAdds";
import { visibleFailedAdds } from "./failedAddsLogic";
import { useQuickAddField } from "./quickAddField";
import { archivedReason, listState, quickAddProblem } from "./quickAddProblem";
import { type AddedChange, changeBack, sendAdd } from "./sendAdd";

export type UseQuickAddOptions = {
  /** Where the field is, to keep its text and show the adds that failed there. A locked field is its own place. */
  place?: string;
  /** Board used when neither the text nor the person names one. Falls back to the default board. */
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
  const boardsQuery = useBoards();
  const { data: boards = [] } = boardsQuery;
  const lockedBoard = useBoard(lockedBoardId ?? "");
  const archivedBoards = useArchivedBoards({ enabled: labelsEnabled && !lockedBoardId });
  const { data: settings } = useSettings();
  const { data: me } = useMe();
  const { data: users = [] } = useUsers();
  const multiUser = isMultiUser(users);
  const activeUsers = useMemo(
    () =>
      multiUser ? users.filter((user) => !user.disabled).map(({ id, username }) => ({ id, username })) : [],
    [multiUser, users],
  );
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const boardIds = useMemo(
    () => (lockedBoardId ? [lockedBoardId] : boards.map((b) => b.id)),
    [lockedBoardId, boards],
  );
  const ownPlace = lockedBoardId ? `${lockedBoardId}:${stageId ?? ""}` : place;
  const { field, values } = useQuickAddField(ownPlace);
  const { text, failedId: editingFailedId, plainDates } = values;
  const setText = useCallback(
    (next: string, isNew = false) => {
      const { text, plainDates } = field.get();
      field.set({ text: next, plainDates: isNew ? [] : movePlain(text, next, plainDates) });
    },
    [field],
  );
  const labels = useLabelsOfBoards(boardIds, { enabled: labelsEnabled || text !== "" });
  /** The text that Enter could not add for want of a board; an edit takes the reason away. */
  const [refusedText, setRefusedText] = useState<string | null>(null);
  const stopEditing = (id: string | null) => {
    if (id && field.get().failedId === id) field.set({ failedId: null });
  };
  const create = useQuickCreateTask();
  const adds = useFailedAddStore();
  const createLabel = useCreateLabel();
  const storedFailedAdds = useFailedAdds(showAllFailedAdds ? null : ownPlace);
  const failedAdds = visibleFailedAdds(storedFailedAdds, { text, editingId: editingFailedId });
  const { openTask } = useOpenTask();
  const { toast } = useToast();

  const pickedBoardId = boards.some((b) => b.id === values.boardId) ? values.boardId : null;
  const fallbackBoardId =
    pickedBoardId ?? defaultBoardId ?? boards.find((b) => b.isDefault)?.id ?? boards[0]?.id;
  const parsed = useMemo(
    () =>
      parseQuickAdd(text, {
        tz,
        dates: "end",
        plainDates,
        defaultDay: defaultDue,
        boards,
        archivedBoards,
        labels,
        defaultBoardId: fallbackBoardId,
        lockedBoardId,
        users: activeUsers,
        multiUser,
        currentUserId: me?.user?.id,
      }),
    [
      text,
      tz,
      plainDates,
      defaultDue,
      boards,
      archivedBoards,
      labels,
      fallbackBoardId,
      lockedBoardId,
      activeUsers,
      multiUser,
      me?.user?.id,
    ],
  );
  const board = boards.find((b) => b.id === (lockedBoardId ?? parsed.boardId ?? fallbackBoardId));

  const phrases = duePhrases(text, parsed);
  const wordsOf = (dates: readonly PlainDate[]) =>
    dates.map(({ start, end }) => text.slice(start, end)).join(" ");
  /** Turns the date that was read back into plain words of the title, until those words change. */
  const keepDatePlain = () => field.set({ plainDates: [...plainDates, ...phrases] });

  const send = (
    { text: typed, plainDates }: Pick<FailedAdd, "text" | "plainDates">,
    vars: QuickCreateVars,
    sourceId: string | null = null,
  ): boolean => {
    if (sourceId && !adds.beginSend(sourceId)) return false;
    const finish = () => {
      if (sourceId) adds.endSend(sourceId);
    };
    let currentVars = { ...vars, idempotencyKey: vars.idempotencyKey ?? randomId() };
    const source = sourceId ? adds.find(sourceId) : undefined;
    // The same words can also mean something else by now, such as another board or day.
    const isEdited =
      source && (source.text !== typed || JSON.stringify(source.vars.input) !== JSON.stringify(vars.input));
    if (sourceId && isEdited) {
      adds.startSendingEdit(sourceId, { text: typed, plainDates, vars: currentVars });
    }
    const keptId =
      sourceId ?? adds.startSending({ place: ownPlace, text: typed, plainDates, vars: currentVars });
    const kept = adds.find(keptId);
    const earlier = kept?.vars.idempotencyKey === currentVars.idempotencyKey ? (kept.earlier ?? []) : [];
    let change: AddedChange | undefined;
    void sendAdd({
      vars: currentVars,
      earlier,
      create: create.mutateAsync,
      tasks: apiOf(qc).tasks,
      onChangeKey: (nextKey) => {
        currentVars = { ...currentVars, idempotencyKey: nextKey };
        adds.setKey(keptId, nextKey);
      },
      onChanged: (made) => {
        change = made;
      },
    }).then((result) => {
      finish();
      if (result.ok) {
        const task = result.value;
        adds.resolve(keptId, typed);
        // The task may be one that an earlier request made, which no cache knows with its new fields.
        if (earlier.length > 0) void qc.invalidateQueries({ refetchType: "active" });
        stopEditing(sourceId);
        onCreated?.(task);
        if (change) return sayChanged(change);
        if (quiet) return;
        toast({
          title: `Created ${task.identifier}`,
          description: task.title ?? undefined,
          action: { label: "Open", onClick: () => openTask(task.identifier) },
        });
        return;
      }
      const existing = result.error instanceof StaleWriteError ? result.error.task?.identifier : undefined;
      const message = existing
        ? `${existing} was already added and has been changed since. It was left as it is.`
        : result.gone
          ? IDEMPOTENCY_GONE_MESSAGE
          : errorMessage(result.error, "Something went wrong.");
      const kept = { place: ownPlace, text: typed, plainDates, message, vars: currentVars, existing };
      const add = adds.keep({ ...kept, earlier: adds.find(keptId)?.earlier }, keptId);
      stopEditing(sourceId);
      if (quiet) return;
      if (existing) {
        toast({
          title: `Could not add “${currentVars.input.title}”`,
          description: message,
          variant: "danger",
          action: { label: `Open ${existing}`, onClick: () => openTask(existing) },
        });
        return;
      }
      toast({
        title: `Could not add “${currentVars.input.title}”`,
        description: message,
        variant: "danger",
        ...(result.gone
          ? {}
          : {
              group: {
                key: `failed:add:${ownPlace}`,
                title: (count: number) => `Could not add ${count} tasks`,
              },
            }),
        action: { label: "Retry", onClick: () => retryAdd(add) },
      });
    });
    return true;
  };

  /** An edit that went into the task its first request had made, with Undo like any other edit. */
  const sayChanged = ({ patch, before, after }: AddedChange) => {
    const refresh = () => void qc.invalidateQueries({ refetchType: "active" });
    toast({
      title: `Updated ${after.identifier}`,
      description: after.title ?? undefined,
      undoMessage: `Restored ${before.title ?? before.identifier}`,
      secondaryAction: { label: "Open", onClick: () => openTask(after.identifier) },
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            await apiOf(qc).tasks.update(after.id, changeBack(patch, before, after));
            return true;
          } catch (error) {
            // Deleted, or changed again since.
            if (isApiError(error) && (error.status === 404 || error.status === 409)) return false;
            if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
            toast({ title: "Could not undo", description: errorMessage(error), variant: "danger" });
            return false;
          } finally {
            refresh();
          }
        },
      },
    });
  };

  const retryAdd = (add: FailedAdd) => {
    if (!adds.find(add.id)) return;
    send(add, retryVars(add), add.id);
  };
  /** Moves a failed text into an empty field; it stays in the failed list until it succeeds or is dropped. */
  const editAdd = (add: FailedAdd) => {
    if (text || !adds.find(add.id)) return;
    field.set({ text: add.text, failedId: add.id, plainDates: add.plainDates ?? [] });
  };

  const submit = (): boolean => {
    if (!parsed.title) return false;
    if (!board || parsed.archivedBoard) {
      setRefusedText(text);
      return false;
    }
    const position = nextPosition?.();
    const due = parsed.due ?? defaultDue;
    const assigneeId = parsed.assigneeId ?? values.assigneeId ?? undefined;
    const input: NewTask & { boardId: string } = {
      title: parsed.title,
      boardId: board.id,
      ...(stageId ? { stageId } : {}),
      ...(due ? { dueAt: due } : {}),
      ...(parsed.priority ? { priority: parsed.priority } : {}),
      ...(parsed.recurrence ? { recurrence: parsed.recurrence } : {}),
      ...(parsed.labelIds.length ? { labelIds: parsed.labelIds } : {}),
      ...(assigneeId ? { assigneeId } : {}),
      ...(position !== undefined ? { position } : {}),
    };
    const source = editingFailedId ? adds.find(editingFailedId) : undefined;
    const sourceId = editingFailedId && source ? editingFailedId : null;
    const taskLabels = labels.filter((l) => input.labelIds?.includes(l.id));
    // Also after an edit: see `sendAdd`. Whoever was told that the first one is a task by now and still
    // sends this wants another one.
    const isAnother = source?.existing !== undefined;
    const idempotencyKey = (source && !isAnother && retryVars(source).idempotencyKey) || randomId();
    const started = send(
      { text, plainDates },
      { input, board, labels: taskLabels, tz, idempotencyKey },
      sourceId,
    );
    if (!started) return false;
    // It is among the adds from here on, until the server has taken it.
    field.set({ text: "", failedId: null });
    return true;
  };

  const boardProblem = parsed.archivedBoard
    ? archivedReason(parsed.archivedBoard.name)
    : board
      ? null
      : quickAddProblem({
          list: listState(boardsQuery),
          ...(lockedBoardId
            ? {
                locked: {
                  board: lockedBoard.data,
                  deleted: isApiError(lockedBoard.error) && lockedBoard.error.status === 404,
                },
              }
            : {}),
        });
  const problem = refusedText !== null && refusedText === text ? boardProblem : null;

  const unknownLabel = board && !parsed.archivedBoard ? parsed.unknownLabels[0] : undefined;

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
          description: errorMessage(error),
          variant: "danger",
          group: {
            key: "failed:create-label",
            title: (count) => `Could not create ${count} labels`,
          },
        });
      },
    );
  };

  /**
   * Enter creates, Shift/Cmd/Ctrl+Enter creates and keeps going, Tab creates an unknown label. Backspace
   * right behind a date first makes that plain, and only then deletes.
   */
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (submit()) onSubmitted?.(event.shiftKey || event.metaKey || event.ctrlKey);
    } else if (event.key === "Tab" && !event.shiftKey && unknownLabel) {
      event.preventDefault();
      createUnknownLabel();
    } else if (
      event.key === "Backspace" &&
      // Some browsers say so only by the code.
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      const { selectionStart, selectionEnd } = event.currentTarget;
      if (selectionStart !== selectionEnd || !phrases.some(({ end }) => end === selectionEnd)) return;
      event.preventDefault();
      keepDatePlain();
    }
  };

  return {
    text,
    setText,
    /** The board and person chosen next to the text, kept with it. */
    picked: { boardId: pickedBoardId, assigneeId: values.assigneeId },
    pick: field.set as (choice: { boardId?: string | null; assigneeId?: string | null }) => void,
    /** Drops the text and the choices, as closing a dialog does. */
    clear: field.clear,
    parsed,
    /** The words that were read as the date, as typed; empty without one. */
    dueText: wordsOf(phrases),
    /** The words that were read as a date and are plain now. */
    plainText: wordsOf(plainDates),
    keepDatePlain,
    tz,
    timeFormat,
    board,
    /** Why the text could not be added. It is still in the field. */
    problem,
    defaultDue,
    unknownLabel,
    creatingLabel: createLabel.isPending,
    submit,
    failedAdds,
    retryAdd,
    openTask,
    editAdd,
    dropAdd: (add: FailedAdd) => {
      adds.take(add.id);
      stopEditing(add.id);
    },
    createUnknownLabel,
    onKeyDown,
  };
}

export type QuickAdd = ReturnType<typeof useQuickAdd>;
