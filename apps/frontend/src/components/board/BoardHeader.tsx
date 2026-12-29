import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Board } from "@taskboard/client";
import {
  Archive,
  ArchiveRestore,
  Check,
  Columns3,
  Eye,
  EyeOff,
  Home,
  MoreHorizontal,
  Pencil,
  Rows3,
  SlidersHorizontal,
  Star,
  Tag,
  Trash2,
} from "lucide-react";
import { type FormEvent, useId, useLayoutEffect, useState } from "react";
import { useBoardAction } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { useUpdateBoard } from "../../api/hooks";
import { apiOf } from "../../api/scope";
import { cn } from "../../lib/cn";
import { useTypedText } from "../../lib/unsavedTexts";
import { useWorkspaceParams } from "../../lib/workspace";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Textarea,
  Tooltip,
  useToast,
} from "../../ui";
import { TopBarTitle } from "../TopBar";
import { LabelsDialog } from "./LabelsManager";
import type { BoardView, StatusFilter } from "./search";
import { useUndoToast } from "./undo";

export interface BoardHeaderProps {
  board: Board;
  /** Open tasks on the whole board, whatever is filtered. */
  openCount: number | undefined;
  status: StatusFilter;
  onStatusChange: (status: StatusFilter) => void;
  onOpenProperties: () => void;
}

/** The board's name, star and menu at the left of the top bar, with the dialogs the menu opens. */
export function BoardHeader({
  board,
  openCount,
  status,
  onStatusChange,
  onOpenProperties,
}: BoardHeaderProps) {
  const updateBoard = useUpdateBoard();
  const action = useBoardAction();
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const workspace = useWorkspaceParams();
  const undoToast = useUndoToast();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  // State, not a ref: on a direct load the bar the title goes into appears a render later.
  const [title, setTitle] = useState<HTMLHeadingElement | null>(null);
  const [wideBar, setWideBar] = useState(true);

  // Matches the bar's `@min-[480px]/bar` container query; portals are outside the container.
  useLayoutEffect(() => {
    const header = title?.closest("header");
    if (!header) return;
    const update = () => {
      const style = getComputedStyle(header);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      setWideBar(header.getBoundingClientRect().width - padding >= 480);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(header);
    return () => observer.disconnect();
  }, [title]);

  const fail = (title: string) => (error: unknown) =>
    toast({
      title,
      description: errorMessage(error),
      variant: "danger",
      group: {
        key: "failed:board",
        title: (count) => `Could not update ${count} boards`,
      },
    });

  const archived = Boolean(board.archivedAt);

  const toggleArchive = () => {
    action.mutate(
      { id: board.id, action: archived ? "unarchive" : "archive" },
      {
        onSuccess: () => {
          if (archived) {
            toast({ title: `Restored ${board.name} from the archive` });
            return;
          }
          undoToast({
            title: `Archived ${board.name}`,
            description: "It no longer shows in the sidebar.",
            undoMessage: `${board.name} is back from the archive`,
            undo: () =>
              apiOf(qc)
                .boards.unarchive(board.id)
                .then(() => undefined),
          });
        },
        onError: fail(archived ? "Could not unarchive the board" : "Could not archive the board"),
      },
    );
  };

  const confirmDelete = () => {
    action.mutate(
      { id: board.id, action: "delete" },
      {
        onSuccess: () => {
          setDeleting(false);
          void navigate({ to: "/$workspaceSlug", params: workspace });
          undoToast({
            title: `Deleted ${board.name}`,
            description: "Its tasks went to the trash with it.",
            undoMessage: `${board.name} is back`,
            undo: () =>
              apiOf(qc)
                .boards.restore(board.id)
                .then(() => undefined),
            onUndone: () =>
              void navigate({
                to: "/$workspaceSlug/boards/$boardId",
                params: { ...workspace, boardId: board.id },
              }),
          });
        },
        onError: fail("Could not delete the board"),
      },
    );
  };

  const toggleStar = () =>
    updateBoard.mutate(
      { id: board.id, patch: { starred: !board.starred } },
      { onError: fail("Could not update the board") },
    );
  const showsCompleted = status !== "open";

  return (
    <>
      <TopBarTitle>
        <h1
          ref={setTitle}
          className="min-w-0 truncate text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6 md:pointer-coarse:text-[length:var(--tb-text-heading)]"
          title={board.name}
        >
          {board.name}
        </h1>
        {openCount !== undefined && (
          <span className="hidden shrink-0 text-sm font-normal tabular-nums text-ink-muted @min-[560px]/bar:inline">
            {openCount} open
          </span>
        )}
        {archived && <Badge variant="warning">Archived</Badge>}
        <div className="flex shrink-0 items-center">
          {wideBar && (
            <span className="inline-flex">
              <Tooltip content={board.starred ? "Unstar" : "Star"}>
                <Button
                  size="md"
                  variant="ghost"
                  iconOnly
                  aria-pressed={board.starred}
                  aria-label={board.starred ? "Unstar board" : "Star board"}
                  onClick={toggleStar}
                >
                  <Star
                    className={cn("h-3.5 w-3.5", board.starred ? "fill-star text-star" : "text-ink-muted")}
                    aria-hidden="true"
                  />
                </Button>
              </Tooltip>
            </span>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="md" variant="ghost" iconOnly aria-label="Board options">
                <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => onStatusChange(showsCompleted ? "open" : "all")}>
                {showsCompleted ? (
                  <EyeOff className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                )}
                {showsCompleted ? "Hide completed tasks" : "Show completed tasks"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setLabelsOpen(true)}>
                <Tag className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                Labels…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onOpenProperties}>
                <SlidersHorizontal className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                Properties…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {!wideBar && (
                <DropdownMenuItem onSelect={toggleStar}>
                  <Star className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  {board.starred ? "Unstar" : "Star"}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setEditing(true)}>
                <Pencil className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                Edit name, key and description…
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={board.isDefault || archived}
                onSelect={() =>
                  action.mutate(
                    { id: board.id, action: "setDefault" },
                    {
                      onSuccess: () => toast({ title: `${board.name} is now the default board` }),
                      onError: fail("Could not set the default board"),
                    },
                  )
                }
              >
                {board.isDefault ? (
                  <Check className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                ) : (
                  <Home className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                )}
                {board.isDefault ? "Default board" : "Set as default board"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={toggleArchive}>
                {archived ? (
                  <ArchiveRestore className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                ) : (
                  <Archive className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                )}
                {archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={() => setDeleting(true)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete board…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TopBarTitle>

      {editing && <EditBoardDialog board={board} onClose={() => setEditing(false)} />}
      <LabelsDialog boardId={board.id} open={labelsOpen} onOpenChange={setLabelsOpen} />

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {board.name}?</DialogTitle>
            <DialogDescription>
              The board, its stages and its tasks move to the trash. You can restore them from there.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" loading={action.isPending} onClick={confirmDelete}>
              Delete board
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Board or List, as a segmented control on desktop/tablet, or one toggle button on narrow touch screens. */
export function ViewSwitch({ view, onChange }: { view: BoardView; onChange: (view: BoardView) => void }) {
  const nextView: BoardView = view === "board" ? "list" : "board";
  return (
    <>
      <Button
        size="md"
        variant="ghost"
        iconOnly
        aria-label={view === "board" ? "Show as list" : "Show as board"}
        onClick={() => onChange(nextView)}
        className="hidden! pointer-coarse:@max-[919px]/bar:inline-flex!"
      >
        {view === "board" ? (
          <Rows3 className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </Button>
      <fieldset className="inline-flex h-7 shrink-0 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface p-px pointer-coarse:@max-[919px]/bar:hidden! md:pointer-coarse:h-[var(--tb-control-h)] md:pointer-coarse:border-0 md:pointer-coarse:p-0 md:pointer-coarse:ring-1 md:pointer-coarse:ring-inset md:pointer-coarse:ring-border-strong/80">
        <legend className="sr-only">View</legend>
        <ViewButton active={view === "board"} onClick={() => onChange("board")} label="Board">
          <Columns3
            className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
            aria-hidden="true"
          />
        </ViewButton>
        <ViewButton active={view === "list"} onClick={() => onChange("list")} label="List">
          <Rows3
            className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
            aria-hidden="true"
          />
        </ViewButton>
      </fieldset>
    </>
  );
}

function ViewButton({
  active,
  onClick,
  label,
  children,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={`${label} view`} shortcut="V">
      <button
        type="button"
        aria-pressed={active}
        aria-label={label}
        onClick={onClick}
        className={cn(
          "inline-flex h-6 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-2 text-xs transition-colors pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:min-w-[var(--tb-control-h)] pointer-coarse:rounded-[var(--radius-md)] pointer-coarse:px-2.5 pointer-coarse:text-[length:var(--tb-text-body)]",
          active ? "bg-surface-active font-medium text-ink" : "text-ink-secondary hover:text-ink",
        )}
      >
        {children}
        <span className="hidden @min-[860px]/bar:inline">{label}</span>
      </button>
    </Tooltip>
  );
}

export function EditBoardDialog({ board, onClose }: { board: Board; onClose: () => void }) {
  const updateBoard = useUpdateBoard();
  const [name, setName] = useState(board.name);
  const [key, setKey] = useState(board.key);
  const [description, setDescription] = useState(board.description ?? "");
  const [error, setError] = useState<string | null>(null);
  const fieldId = useId();
  useTypedText("Board name", name === board.name ? "" : name);
  useTypedText("Board description", description === (board.description ?? "") ? "" : description);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    updateBoard.mutate(
      {
        id: board.id,
        patch: {
          name: name.trim(),
          description: description.trim() || null,
          ...(key.trim().toUpperCase() !== board.key ? { key: key.trim() } : {}),
        },
      },
      {
        onSuccess: onClose,
        onError: (err) => setError(errorMessage(err, "Could not save the board")),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader className="mb-1">
            <DialogTitle>Edit board</DialogTitle>
            <DialogDescription>
              Tasks keep their numbers when the key changes, and links like {board.key}-1 keep working.
            </DialogDescription>
          </DialogHeader>
          <label htmlFor={`${fieldId}-name`} className="block space-y-1 text-xs font-medium text-ink">
            <span>Name</span>
            <Input
              id={`${fieldId}-name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={120}
            />
          </label>
          <label htmlFor={`${fieldId}-key`} className="block space-y-1 text-xs font-medium text-ink">
            <span>Key</span>
            <Input
              id={`${fieldId}-key`}
              value={key}
              onChange={(e) => setKey(e.target.value.toUpperCase())}
              required
              maxLength={5}
              className="font-mono uppercase"
              invalid={Boolean(error)}
            />
          </label>
          <label htmlFor={`${fieldId}-description`} className="block space-y-1 text-xs font-medium text-ink">
            <span>Description</span>
            <Textarea
              id={`${fieldId}-description`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="dark:bg-surface-hover"
            />
          </label>
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={updateBoard.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
