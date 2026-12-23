import type { Label, Task } from "@taskboard/client";
import { Check, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { errorMessage } from "../../../api/client";
import { useCreateLabel, useLabels, useSetTaskLabels } from "../../../api/hooks";
import { cn } from "../../../lib/cn";
import { Button, Input, PopoverList, useToast } from "../../../ui";

const LABEL_COLORS = ["#4654d8", "#1f845a", "#b56817", "#c93b3b", "#0f766e", "#7c3aed", "#be185d", "#475569"];

/** Ticks a task's labels, or makes a new one from what was typed. */
export function LabelPicker({ task }: { task: Pick<Task, "id" | "boardId" | "labels"> }) {
  const { data: boardLabels = [] } = useLabels(task.boardId);
  const setTaskLabels = useSetTaskLabels();
  const createLabel = useCreateLabel();
  const { toast } = useToast();

  const [query, setQuery] = useState("");
  const [newColor, setNewColor] = useState(LABEL_COLORS[0] ?? "#4654d8");

  const selectedIds = useMemo(() => new Set(task.labels.map((l) => l.id)), [task.labels]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return boardLabels;
    return boardLabels.filter((l) => l.name.toLowerCase().includes(q));
  }, [boardLabels, query]);

  const trimmedQuery = query.trim();
  const exactExists = boardLabels.some((l) => l.name.toLowerCase() === trimmedQuery.toLowerCase());

  const applyLabels = async (nextLabels: Label[] | Task["labels"]) => {
    const labelIds = nextLabels.map((l) => l.id);
    try {
      await setTaskLabels.mutateAsync({
        idOrKey: task.id,
        labelIds,
        optimisticLabels: nextLabels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
      });
    } catch (err) {
      toast({
        title: "Could not update labels",
        description: errorMessage(err, "Failed to save labels."),
        variant: "danger",
        group: {
          key: "failed:label",
          title: (count) => `Could not update ${count} labels`,
        },
      });
    }
  };

  const toggleLabel = (label: Label) => {
    const exists = selectedIds.has(label.id);
    const next = exists ? task.labels.filter((l) => l.id !== label.id) : [...task.labels, label];
    void applyLabels(next);
  };

  const handleCreateInline = async () => {
    if (!trimmedQuery || exactExists || createLabel.isPending) return;
    try {
      const created = await createLabel.mutateAsync({
        boardId: task.boardId,
        input: { name: trimmedQuery, color: newColor },
      });
      setQuery("");
      await applyLabels([...task.labels, created]);
    } catch (err) {
      toast({
        title: "Could not create label",
        description: errorMessage(err, "Failed to create label."),
        variant: "danger",
        group: {
          key: "failed:label",
          title: (count) => `Could not update ${count} labels`,
        },
      });
    }
  };

  return (
    <div className="space-y-2">
      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter or create label…"
        autoFocus
        maxLength={100}
        className="h-7 text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-input)]"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && trimmedQuery && !exactExists) {
            e.preventDefault();
            void handleCreateInline();
          }
        }}
      />

      <PopoverList>
        {filtered.length === 0 && !trimmedQuery && (
          <p className="px-2 py-2 text-xs text-ink-muted">No labels on this board yet.</p>
        )}
        {filtered.map((label) => {
          const checked = selectedIds.has(label.id);
          return (
            // biome-ignore lint/a11y/useSemanticElements: a checkbox input can't hold the row's colour dot
            <button
              key={label.id}
              type="button"
              role="checkbox"
              aria-checked={checked}
              onClick={() => toggleLabel(label)}
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink hover:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-4 w-4 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border",
                  checked
                    ? "border-accent-solid bg-accent-solid text-accent-ink"
                    : "border-border-strong bg-surface",
                )}
              >
                {checked && <Check className="h-3 w-3 stroke-[2.5]" />}
              </span>
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: label.color ?? "var(--tb-ink-muted)" }}
              />
              <span className="truncate">{label.name}</span>
            </button>
          );
        })}
      </PopoverList>

      {trimmedQuery && !exactExists && (
        <div className="border-t border-border pt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-1 px-1 pointer-coarse:gap-2">
            {LABEL_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Color ${color}`}
                onClick={() => setNewColor(color)}
                className={cn(
                  "h-4 w-4 rounded-full cursor-pointer transition-transform pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
                  newColor === color && "ring-2 ring-accent ring-offset-1 ring-offset-surface scale-110",
                )}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <Button
            size="sm"
            variant="secondary"
            className="w-full justify-start"
            loading={createLabel.isPending}
            onClick={() => void handleCreateInline()}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="truncate">Create "{trimmedQuery}"</span>
          </Button>
        </div>
      )}
    </div>
  );
}
