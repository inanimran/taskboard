import { ChevronDown } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useBoards, useMe, useMultiUser, useUsers } from "../api/hooks";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
} from "../ui";
import { AssigneePicker } from "./AssigneePicker";
import { Avatar, UnassignedIcon } from "./Avatar";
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
  const multiUser = useMultiUser();
  const { data: users = [] } = useUsers();
  const { data: me } = useMe();
  const [assigneeOpen, setAssigneeOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const quick = useQuickAdd({
    place: "dialog",
    labelsEnabled: open,
    onSubmitted: (keepOpen) => {
      if (keepOpen) inputRef.current?.focus();
      else close();
    },
  });
  const { pick, picked } = quick;
  const { assigneeId } = picked;
  const hasText = quick.text.trim() !== "";

  /** Closing drops the text, like closing a new board. Leaving the page with it open does not. */
  const close = () => {
    quick.clear();
    setAssigneeOpen(false);
    onOpenChange(false);
  };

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
    // The boards list changes with every new task; the board picked for the next one must not. Nor does
    // the one picked for text that is still here from before.
    if (picked.boardId && (!justOpened || hasText)) return;
    if (initial !== picked.boardId) pick({ boardId: initial || null });
  }, [open, defaultBoardId, boards, picked.boardId, hasText, pick]);

  const parsedAssigneeId = quick.parsed.assigneeId ?? null;
  const selectedAssigneeId = parsedAssigneeId ?? assigneeId;
  const selectedUser = useMemo(() => {
    if (!selectedAssigneeId) return null;
    const listed = users.find((user) => user.id === selectedAssigneeId);
    if (listed) return { id: listed.id, username: listed.username, disabled: false };
    if (selectedAssigneeId === me?.user?.id && me?.user) {
      return { id: me.user.id, username: me.user.username, disabled: false };
    }
    if (parsedAssigneeId) {
      const name =
        quick.parsed.assigneeName === "you"
          ? (me?.user?.username ?? "You")
          : (quick.parsed.assigneeName ?? "…");
      return { id: selectedAssigneeId, username: name, disabled: false };
    }
    return null;
  }, [users, me?.user, selectedAssigneeId, parsedAssigneeId, quick.parsed.assigneeName]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (quick.submit()) close();
    else inputRef.current?.focus();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="max-w-md!">
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription className="pointer-coarse:-mr-10 pointer-coarse:mt-2">
            Add details inline, like “!high #bug tomorrow”.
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
              <QuickAddHelp place="dialog" />
            </div>
            <QuickAddSummary quick={quick} className="min-h-5 px-0.5" />
          </div>
          {(boards.length > 0 || multiUser) && (
            <div className={multiUser ? "grid grid-cols-1 gap-2 sm:grid-cols-2" : undefined}>
              {boards.length > 0 && (
                <div className="min-w-0">
                  <label
                    htmlFor="new-task-board"
                    className="mb-1 block text-xs font-medium text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]"
                  >
                    Board
                  </label>
                  <Select
                    id="new-task-board"
                    value={quick.board?.id ?? ""}
                    onValueChange={(boardId) => pick({ boardId })}
                    disabled={Boolean(quick.parsed.boardId)}
                    options={boards.map((b) => ({ value: b.id, label: `${b.name} (${b.key})` }))}
                  />
                </div>
              )}
              {multiUser && (
                <div className="min-w-0">
                  <label
                    htmlFor="new-task-assignee"
                    className="mb-1 block text-xs font-medium text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]"
                  >
                    Assignee
                  </label>
                  <Popover open={assigneeOpen} onOpenChange={setAssigneeOpen}>
                    <PopoverTrigger asChild>
                      <button
                        id="new-task-assignee"
                        type="button"
                        disabled={Boolean(parsedAssigneeId)}
                        aria-haspopup="listbox"
                        aria-expanded={assigneeOpen}
                        className="inline-flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border-strong bg-surface px-3 text-sm text-ink hover:border-border-strong focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
                          {selectedUser ? (
                            <>
                              <Avatar user={selectedUser} size="md" />
                              <span className="min-w-0 truncate" title={selectedUser.username}>
                                {selectedUser.id === me?.user?.id
                                  ? `${selectedUser.username} (you)`
                                  : selectedUser.username}
                              </span>
                            </>
                          ) : (
                            <>
                              <UnassignedIcon size="md" />
                              <span className="truncate">Unassigned</span>
                            </>
                          )}
                        </span>
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-60 p-2">
                      <AssigneePicker
                        value={selectedAssigneeId}
                        current={
                          selectedUser
                            ? {
                                id: selectedUser.id,
                                username: selectedUser.username,
                                disabled: false,
                              }
                            : null
                        }
                        onPick={(user) => {
                          pick({ assigneeId: user?.id ?? null });
                          setAssigneeOpen(false);
                        }}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <p className="mr-auto hidden items-center gap-1 whitespace-nowrap text-xs text-ink-muted sm:flex pointer-coarse:hidden">
              <Kbd>shift+enter</Kbd>
              <span>to add another</span>
            </p>
            <Button variant="ghost" onClick={close}>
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
