import { type FormEvent, useEffect, useRef, useState } from "react";
import { useBoards } from "../api/hooks";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Kbd,
  Select,
} from "../ui";
import { HighlightedInput } from "./quick-add/HighlightedInput";
import { QuickAddHelp } from "./quick-add/QuickAddHelp";
import { QuickAddSummary } from "./quick-add/QuickAddSummary";
import { useQuickAdd } from "./quick-add/useQuickAdd";

export interface NewTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultBoardId?: string;
}

export function NewTaskDialog({ open, onOpenChange, defaultBoardId }: NewTaskDialogProps) {
  const { data: boards = [] } = useBoards();
  const [boardId, setBoardId] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const quick = useQuickAdd({
    place: "dialog",
    defaultBoardId: boardId || undefined,
    labelsEnabled: open,
    onSubmitted: (keepOpen) => {
      if (keepOpen) inputRef.current?.focus();
      else onOpenChange(false);
    },
  });
  const { setText } = quick;

  const wasOpen = useRef(false);
  useEffect(() => {
    const justOpened = open && !wasOpen.current;
    wasOpen.current = open;
    if (!open) return;
    const matched = defaultBoardId
      ? boards.find((b) => b.id === defaultBoardId || b.key.toLowerCase() === defaultBoardId.toLowerCase())
          ?.id
      : undefined;
    const initial = matched ?? boards.find((b) => b.isDefault)?.id ?? boards[0]?.id ?? "";
    // The boards list changes with every new task; the board picked for the next one must not.
    setBoardId((current) => (!justOpened && boards.some((b) => b.id === current) ? current : initial));
  }, [open, defaultBoardId, boards]);

  useEffect(() => {
    if (!open) setText("");
  }, [open, setText]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (quick.submit()) onOpenChange(false);
    else inputRef.current?.focus();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md!">
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription className="pointer-coarse:-mr-10 pointer-coarse:mt-2">
            Add details inline, like “tomorrow 5pm !high #bug”.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center rounded-[var(--radius-md)] border border-border-strong bg-surface pr-1 transition-colors hover:border-border-strong focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25 focus-within:hover:border-accent dark:bg-surface-hover">
              <HighlightedInput
                ref={inputRef}
                aria-label="Task title"
                placeholder="What needs doing?"
                value={quick.text}
                onValueChange={quick.setText}
                onKeyDown={quick.onKeyDown}
                tokens={quick.parsed.tokens}
                unknownLabels={quick.parsed.unknownLabels}
                textClassName="h-7 px-2 text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]"
                maxLength={500}
                autoFocus
              />
              <QuickAddHelp />
            </div>
            <QuickAddSummary quick={quick} className="min-h-5 px-0.5" />
          </div>
          {boards.length > 0 && (
            <div>
              <label
                htmlFor="new-task-board"
                className="mb-1 block text-xs font-medium text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]"
              >
                Board
              </label>
              <Select
                id="new-task-board"
                value={quick.board?.id ?? boardId}
                onValueChange={setBoardId}
                disabled={Boolean(quick.parsed.boardId)}
                options={boards.map((b) => ({ value: b.id, label: `${b.name} (${b.key})` }))}
              />
            </div>
          )}
          <DialogFooter>
            <p className="mr-auto hidden items-center gap-1 whitespace-nowrap text-xs text-ink-muted sm:flex pointer-coarse:hidden">
              <Kbd>shift+enter</Kbd>
              <span>to add another</span>
            </p>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!quick.parsed.title}>
              Create task
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
