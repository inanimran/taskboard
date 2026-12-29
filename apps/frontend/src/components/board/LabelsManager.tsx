import type { Label } from "@taskboard/client";
import { Plus, Trash2 } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { useBoardLabels, useCreateBoardLabel, useDeleteLabel, useUpdateLabel } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { useTypedText } from "../../lib/unsavedTexts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  useToast,
} from "../../ui";
import { ColorSwatches, PALETTE } from "./TaskMeta";

/** Creates, renames, recolors and deletes the board's labels; opened from the board menu. */
export function LabelsDialog({
  boardId,
  open,
  onOpenChange,
}: {
  boardId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: labels = [] } = useBoardLabels(boardId);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(PALETTE[6]?.value ?? null);
  useTypedText("New label", open ? name : "");
  const create = useCreateBoardLabel(boardId);
  const { toast } = useToast();

  const reportError = (title: string) => (error: unknown) =>
    toast({
      title,
      description: errorMessage(error),
      variant: "danger",
      group: {
        key: "failed:label",
        title: (count) => `Could not update ${count} labels`,
      },
    });

  const add = () => {
    const text = name.trim();
    if (!text) return;
    create.mutate(
      { name: text, color },
      {
        onSuccess: () => {
          setName("");
          // Step through the palette so consecutive labels get distinct colours.
          const index = PALETTE.findIndex((c) => c.value === color);
          setColor(PALETTE[(index + 1) % PALETTE.length]?.value ?? null);
        },
        onError: reportError("Could not add the label"),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable={false}>
        <DialogHeader className="mb-2">
          <DialogTitle>Labels</DialogTitle>
          <DialogDescription>Renaming or recoloring a label changes it on every task.</DialogDescription>
        </DialogHeader>
        <ul className="tb-menu-scroll -ml-2 -mr-4 min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          {labels.length === 0 && (
            <li className="px-2 py-2 text-xs text-ink-muted">No labels on this board yet.</li>
          )}
          {labels.map((label) => (
            <LabelRow key={label.id} boardId={boardId} label={label} onError={reportError} />
          ))}
        </ul>
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          <div className="flex items-center gap-1.5">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  add();
                }
              }}
              placeholder="New label"
              aria-label="New label name"
              className="h-7 min-w-0 flex-1 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface px-2 text-sm text-ink outline-none placeholder:text-ink-muted focus:border-accent focus:ring-2 focus:ring-accent/25 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]"
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={add}
              loading={create.isPending}
              disabled={!name.trim()}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add
            </Button>
          </div>
          <ColorSwatches value={color} onChange={setColor} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LabelRow({
  boardId,
  label,
  onError,
}: {
  boardId: string;
  label: Label;
  onError: (title: string) => (error: unknown) => void;
}) {
  const update = useUpdateLabel(boardId);
  const remove = useDeleteLabel(boardId);
  const [picking, setPicking] = useState(false);
  const [typed, setTyped] = useState(label.name);
  useTypedText("Label name", typed === label.name ? "" : typed);
  const [confirming, setConfirming] = useState(false);

  const rename = (value: string) => {
    const text = value.trim();
    if (text && text !== label.name) {
      update.mutate(
        { id: label.id, patch: { name: text } },
        { onError: onError("Could not rename the label") },
      );
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.currentTarget.value = label.name;
      setTyped(label.name);
    }
  };

  return (
    <li className="px-2 py-0.5">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={`Change color of ${label.name}`}
          aria-expanded={picking}
          onClick={() => setPicking((open) => !open)}
          className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] hover:bg-surface-hover pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
        >
          <span
            className="h-3 w-3 rounded-full bg-ink-muted pointer-coarse:h-4 pointer-coarse:w-4"
            style={label.color ? { backgroundColor: label.color } : undefined}
          />
        </button>
        <input
          defaultValue={label.name}
          key={label.name}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={(event) => {
            setTyped(label.name);
            rename(event.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
          aria-label={`Label name: ${label.name}`}
          className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-transparent bg-transparent px-1.5 text-sm text-ink outline-none hover:border-border focus:border-accent focus:bg-surface pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-input)]"
        />
        {confirming ? (
          <Button
            autoFocus
            size="sm"
            variant="danger"
            className="h-6 px-2 text-xs"
            onClick={() => remove.mutate(label.id, { onError: onError("Could not delete the label") })}
            onBlur={() => setConfirming(false)}
          >
            Delete
          </Button>
        ) : (
          <button
            type="button"
            aria-label={`Delete ${label.name}`}
            onClick={() => setConfirming(true)}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-danger-soft hover:text-danger pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
          >
            <Trash2
              className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
              aria-hidden="true"
            />
          </button>
        )}
      </div>
      {picking && (
        <div className="py-1.5 pl-8">
          <ColorSwatches
            value={label.color}
            onChange={(next) => {
              setPicking(false);
              update.mutate(
                { id: label.id, patch: { color: next } },
                { onError: onError("Could not recolor") },
              );
            }}
          />
        </div>
      )}
    </li>
  );
}
