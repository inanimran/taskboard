import { Plus } from "lucide-react";
import { forwardRef, type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import { useCreateStage } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { useTypedText } from "../../lib/unsavedTexts";
import { useToast } from "../../ui";
import {
  claimStageAttempt,
  releaseStageAttempt,
  replaceStageAttempt,
  restoreStageName,
  shouldRestoreStageName,
  stageFailureTitle,
  stageKeysForBoard,
} from "./addStageLogic";

/** The "Add stage" field after the last column. */
export const AddStageColumn = memo(
  forwardRef<HTMLInputElement, { boardId: string }>(function AddStageColumn({ boardId }, ref) {
    const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
    const namesRef = useRef(names);
    const pendingKeysRef = useRef(new Map<string, Map<string, string>>());
    const boardRef = useRef(boardId);
    boardRef.current = boardId;
    const mountedRef = useRef(true);
    const createStage = useCreateStage(boardId);
    const { toast } = useToast();

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    const name = names.get(boardId) ?? "";
    useTypedText("New stage", name);

    const setNameFor = (targetBoardId: string, value: string) => {
      const next = new Map(namesRef.current);
      if (value) next.set(targetBoardId, value);
      else next.delete(targetBoardId);
      namesRef.current = next;
      setNames(next);
    };

    const onKeyDown = async (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;
      const pressedBoardId = boardId;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const typed = (namesRef.current.get(pressedBoardId) ?? "").trim();
        if (typed) stageKeysForBoard(pendingKeysRef.current, pressedBoardId).delete(typed);
        setNameFor(pressedBoardId, "");
        event.currentTarget.blur();
        return;
      }
      if (event.key !== "Enter") return;
      event.preventDefault();
      const text = (namesRef.current.get(pressedBoardId) ?? "").trim();
      if (!text) return;
      const boardKeys = stageKeysForBoard(pendingKeysRef.current, pressedBoardId);
      const attempt = claimStageAttempt(boardKeys, text);
      let currentKey = attempt.key;
      setNameFor(pressedBoardId, "");
      const result = await sendIdempotent(
        attempt.key,
        (key) => {
          replaceStageAttempt(boardKeys, text, currentKey, key);
          currentKey = key;
        },
        (idempotencyKey) => createStage.mutateAsync({ boardId: pressedBoardId, name: text, idempotencyKey }),
      );
      if (result.ok) {
        releaseStageAttempt(boardKeys, text, currentKey);
        return;
      }
      const restored = shouldRestoreStageName(
        mountedRef.current,
        pressedBoardId,
        boardRef.current,
        namesRef.current.get(pressedBoardId) ?? "",
      );
      if (restored) setNameFor(pressedBoardId, restoreStageName("", text).next);
      toast({
        title: stageFailureTitle(text, restored),
        description: result.gone ? IDEMPOTENCY_GONE_MESSAGE : errorMessage(result.error),
        variant: "danger",
        ...(result.gone || !restored
          ? {}
          : {
              group: {
                key: "failed:stage",
                title: (count) => `Could not update ${count} stages`,
              },
            }),
      });
    };

    return (
      <div className="w-[min(13.5rem,calc(100vw-3rem))] shrink-0 snap-start self-start">
        <div className="flex items-center gap-1.5 rounded-[var(--radius-lg)] border border-border hover:border-border-strong px-2 text-ink-muted focus-within:border-accent focus-within:bg-surface">
          <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <input
            ref={ref}
            value={name}
            onChange={(event) => setNameFor(boardId, event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Add stage"
            aria-label="New stage name"
            className="h-7 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-muted pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-input)]"
          />
        </div>
      </div>
    );
  }),
);
