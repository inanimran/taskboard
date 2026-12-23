import { Plus } from "lucide-react";
import { forwardRef, type KeyboardEvent, memo, useState } from "react";
import { useCreateStage } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { useToast } from "../../ui";

/** The "Add stage" field after the last column. */
export const AddStageColumn = memo(
  forwardRef<HTMLInputElement, { boardId: string }>(function AddStageColumn({ boardId }, ref) {
    const [name, setName] = useState("");
    const createStage = useCreateStage(boardId);
    const { toast } = useToast();

    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setName("");
        event.currentTarget.blur();
        return;
      }
      if (event.key !== "Enter") return;
      event.preventDefault();
      const text = name.trim();
      if (!text) return;
      setName("");
      createStage.mutate(
        { name: text },
        {
          onError: (error) => {
            setName(text);
            toast({
              title: "Could not add the stage",
              description: errorMessage(error),
              variant: "danger",
              group: {
                key: "failed:stage",
                title: (count) => `Could not update ${count} stages`,
              },
            });
          },
        },
      );
    };

    return (
      <div className="w-[min(13.5rem,calc(100vw-3rem))] shrink-0 snap-start self-start">
        <div className="flex items-center gap-1.5 rounded-[var(--radius-lg)] border border-border hover:border-border-strong px-2 text-ink-muted focus-within:border-accent focus-within:bg-surface">
          <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <input
            ref={ref}
            value={name}
            onChange={(event) => setName(event.target.value)}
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
