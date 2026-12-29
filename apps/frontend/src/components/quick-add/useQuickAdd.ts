import { useQueryClient } from "@tanstack/react-query";
import type { Label, NewTask, Task } from "@taskboard/client";
import { type KeyboardEvent, useMemo, useState } from "react";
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
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { queryKeys } from "../../api/keys";
import { randomId } from "../../api/ownEvents";
import { isMultiUser } from "../../lib/assigning";
import { safeTimezone, timeFormatOf } from "../../lib/date";
import { parseQuickAdd } from "../../lib/quickAdd";
import { useOpenTask } from "../../lib/useOpenTask";
import { useToast } from "../../ui";
import {
  beginFailedAddSend,
  endFailedAddSend,
  type FailedAdd,
  findFailedAdd,
  keepFailedAdd,
  resolveFailedAddOnSuccess,
  retryVars,
  setFailedAddKey,
  takeFailedAdd,
  useFailedAdds,
} from "./failedAdds";
import { visibleFailedAdds } from "./failedAddsLogic";
import { archivedReason, listState, quickAddProblem } from "./quickAddProblem";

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
  /** Chosen in the new-task dialog when the title names no `@person`. */
  assigneeId?: string | null;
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
  assigneeId: chosenAssigneeId,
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
  const labels = useLabelsOfBoards(boardIds, { enabled: labelsEnabled });
  const [text, setText] = useState("");
  /** The text that Enter could not add for want of a board; an edit takes the reason away. */
  const [refusedText, setRefusedText] = useState<string | null>(null);
  const [editingFailedId, setEditingFailedId] = useState<string | null>(null);
  const create = useQuickCreateTask();
  const createLabel = useCreateLabel();
  const failedPlace = lockedBoardId ? `${lockedBoardId}:${stageId ?? ""}` : place;
  const storedFailedAdds = useFailedAdds(showAllFailedAdds ? null : failedPlace);
  const failedAdds = visibleFailedAdds(storedFailedAdds, { text, editingId: editingFailedId });
  const { openTask } = useOpenTask();
  const { toast } = useToast();

  const fallbackBoardId = defaultBoardId ?? boards.find((b) => b.isDefault)?.id ?? boards[0]?.id;
  const parsed = useMemo(
    () =>
      parseQuickAdd(text, {
        tz,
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

  const send = (typed: string, vars: QuickCreateVars, sourceId: string | null = null): boolean => {
    if (sourceId && !beginFailedAddSend(sourceId)) return false;
    const finish = () => {
      if (sourceId) endFailedAddSend(sourceId);
    };
    let currentVars: QuickCreateVars = { ...vars, idempotencyKey: vars.idempotencyKey ?? randomId() };
    void sendIdempotent(
      currentVars.idempotencyKey ?? randomId(),
      (nextKey) => {
        currentVars = { ...currentVars, idempotencyKey: nextKey };
        if (sourceId) setFailedAddKey(sourceId, nextKey);
      },
      (idempotencyKey) => create.mutateAsync({ ...currentVars, idempotencyKey }),
    ).then((result) => {
      finish();
      if (result.ok) {
        const task = result.value;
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
        return;
      }
      const message = result.gone
        ? IDEMPOTENCY_GONE_MESSAGE
        : errorMessage(result.error, "Something went wrong.");
      const add = keepFailedAdd({ place: failedPlace, text: typed, message, vars: currentVars }, sourceId);
      if (sourceId) setEditingFailedId((current) => (current === sourceId ? null : current));
      if (quiet) return;
      toast({
        title: `Could not add “${currentVars.input.title}”`,
        description: message,
        variant: "danger",
        ...(result.gone
          ? {}
          : {
              group: {
                key: `failed:add:${failedPlace}`,
                title: (count: number) => `Could not add ${count} tasks`,
              },
            }),
        action: { label: "Retry", onClick: () => retryAdd(add) },
      });
    });
    return true;
  };

  const retryAdd = (add: FailedAdd) => {
    if (!findFailedAdd(add.id)) return;
    send(add.text, retryVars(add), add.id);
  };
  /** Moves a failed text into an empty field; it stays in the failed list until it succeeds or is dropped. */
  const editAdd = (add: FailedAdd) => {
    if (text || !findFailedAdd(add.id)) return;
    setEditingFailedId(add.id);
    setText(add.text);
  };

  const submit = (): boolean => {
    if (!parsed.title) return false;
    if (!board || parsed.archivedBoard) {
      setRefusedText(text);
      return false;
    }
    const position = nextPosition?.();
    const due = parsed.due ?? defaultDue;
    const assigneeId = parsed.assigneeId ?? chosenAssigneeId ?? undefined;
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
    const source = editingFailedId ? findFailedAdd(editingFailedId) : undefined;
    const sourceId = editingFailedId && source ? editingFailedId : null;
    const taskLabels = labels.filter((l) => input.labelIds?.includes(l.id));
    const sameFields =
      source &&
      source.text === text &&
      source.vars.board.id === board.id &&
      source.vars.tz === tz &&
      JSON.stringify(source.vars.input) === JSON.stringify(input) &&
      JSON.stringify(source.vars.labels.map((l) => l.id)) === JSON.stringify(taskLabels.map((l) => l.id));
    const idempotencyKey =
      sameFields && source?.vars.idempotencyKey
        ? (retryVars(source).idempotencyKey ?? randomId())
        : randomId();
    const started = send(text, { input, board, labels: taskLabels, tz, idempotencyKey }, sourceId);
    if (!started) return false;
    setEditingFailedId(null);
    setText("");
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
    /** Why the text could not be added. It is still in the field. */
    problem,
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
