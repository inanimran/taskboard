import { ArchiveRestore } from "lucide-react";
import { useMemo } from "react";
import { isApiError } from "../../api/client";
import { useBoards, useUnarchiveBoard } from "../../api/hooks";
import { Badge, Button, useToast } from "../../ui";

export function ArchivedBoardsSection() {
  const { data: allBoards = [] } = useBoards({ includeArchived: true });
  const unarchiveBoard = useUnarchiveBoard();
  const { toast } = useToast();

  const archivedBoards = useMemo(() => allBoards.filter((b) => b.archivedAt !== null), [allBoards]);

  const handleUnarchive = async (boardId: string, name: string) => {
    try {
      await unarchiveBoard.mutateAsync(boardId);
      toast({ title: `Unarchived "${name}"`, variant: "success" });
    } catch (err) {
      toast({
        title: "Could not unarchive board",
        description: isApiError(err) ? err.message : "Failed to unarchive board.",
        variant: "danger",
      });
    }
  };

  return (
    <section className="space-y-2 rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink">Archived boards</h2>
      {archivedBoards.length === 0 ? (
        <p className="text-xs text-ink-muted">No archived boards.</p>
      ) : (
        <ul className="divide-y divide-border">
          {archivedBoards.map((board) => (
            <li key={board.id} className="flex items-center justify-between gap-2 py-1 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-ink">{board.name}</span>
                <Badge variant="neutral" className="font-mono">
                  {board.key}
                </Badge>
              </div>
              <Button
                size="sm"
                variant="secondary"
                loading={unarchiveBoard.isPending}
                onClick={() => void handleUnarchive(board.id, board.name)}
              >
                <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Unarchive</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
