import type { Task } from "@taskboard/client";
import { useRef } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui";
import { type ChipMenuProps, FIELD_BLOCK_TRIGGER_CLS, PropertyRow } from "./Chip";
import { LabelPicker } from "./LabelPicker";

/** All task labels on one row, quiet coloured dots without boxes; clicking opens the label picker. */
export function LabelChips({ task, open, onOpenChange: setOpen }: ChipMenuProps & { task: Task }) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const labelNames = task.labels.map((label) => label.name).join(", ");

  return (
    <PropertyRow label="Labels">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-label={labelNames ? `Labels: ${labelNames}` : "Edit labels"}
            className={`${FIELD_BLOCK_TRIGGER_CLS} flex-wrap gap-x-3 gap-y-1 pointer-coarse:gap-x-5 pointer-coarse:gap-y-2`}
          >
            {task.labels.length > 0 ? (
              task.labels.map((label) => (
                <span key={label.id} className="inline-flex min-w-0 max-w-full items-center gap-1">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted"
                    style={label.color ? { backgroundColor: label.color } : undefined}
                  />
                  <span className="truncate">{label.name}</span>
                </span>
              ))
            ) : (
              <span className="text-ink-muted">Add labels</span>
            )}
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="start"
          className="w-54 p-2"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement === document.body) {
              triggerRef.current?.focus({ preventScroll: true });
            }
          }}
        >
          <LabelPicker task={task} />
        </PopoverContent>
      </Popover>
    </PropertyRow>
  );
}
