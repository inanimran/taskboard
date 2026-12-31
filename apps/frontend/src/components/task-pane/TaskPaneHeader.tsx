import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Task, TaskBreadcrumbItem } from "@taskboard/client";
import {
  ArrowRightLeft,
  Bot,
  Check,
  Copy,
  CopyPlus,
  Link2,
  MoreHorizontal,
  Paperclip,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../../api/client";
import { useCopyForAgent, warmAgentPrompt } from "../../lib/agentPrompt";
import { copyText } from "../../lib/clipboard";
import { keyOf } from "../../lib/taskKeys";
import { useWorkspaceParams } from "../../lib/workspace";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  Tooltip,
  useToast,
} from "../../ui";
import { usePaneFiles } from "./files/paneFiles";
import { SaveStatusSlot } from "./SaveStatus";
import { useTaskGone } from "./taskGone";

export interface TaskPaneHeaderProps {
  task: Task;
  boardName?: string;
  breadcrumb: TaskBreadcrumbItem[];
  canMoveBoard: boolean;
  onOpenTask: (identifier: string) => void;
  onDuplicate: () => void;
  onOpenMove: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function TaskPaneHeader({
  task,
  boardName,
  breadcrumb,
  canMoveBoard,
  onOpenTask,
  onDuplicate,
  onOpenMove,
  onDelete,
  onClose,
}: TaskPaneHeaderProps) {
  const gone = useTaskGone();
  const { canAttach, pick } = usePaneFiles();
  const { toast } = useToast();
  const qc = useQueryClient();
  const copyForAgent = useCopyForAgent();
  const [copiedId, setCopiedId] = useState(false);

  useEffect(() => {
    if (!copiedId) return;
    const id = window.setTimeout(() => setCopiedId(false), 1500);
    return () => window.clearTimeout(id);
  }, [copiedId]);

  const handleCopyIdentifier = async () => {
    try {
      await copyText(task.identifier);
      setCopiedId(true);
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(
          err,
          err instanceof Error ? err.message : "Could not copy identifier to clipboard.",
        ),
        variant: "danger",
      });
    }
  };

  const workspace = useWorkspaceParams();
  const handleCopyLink = async () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("task", task.identifier);
      url.searchParams.delete("comment");
      await copyText(url.toString());
      toast({ title: "Link copied", variant: "success" });
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(
          err,
          err instanceof Error ? err.message : "Could not copy link to clipboard.",
        ),
        variant: "danger",
      });
    }
  };

  return (
    // The line only shows once content has scrolled under the header.
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-transparent pr-3 pl-4 transition-colors duration-100 in-data-[scrolled=true]:border-border pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:gap-0 pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-[max(4px,env(safe-area-inset-right))] pointer-coarse:pl-[max(12px,env(safe-area-inset-left))]">
      <nav aria-label="Task breadcrumb" className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
          <li className="min-w-0">
            <Link
              to="/$workspaceSlug/boards/$boardId"
              params={{ ...workspace, boardId: task.boardId }}
              className="flex h-6 items-center rounded-[var(--radius-sm)] px-1 hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-1.5"
            >
              <span className="truncate">{boardName ?? "Board"}</span>
            </Link>
          </li>
          {breadcrumb.map((ancestor) => (
            <li key={ancestor.id} className="flex shrink-0 items-center">
              <Slash />
              <button
                type="button"
                title={ancestor.title ?? undefined}
                onClick={() => onOpenTask(ancestor.identifier)}
                className="h-6 cursor-pointer rounded-[var(--radius-sm)] px-1 tabular-nums hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-1.5"
              >
                {ancestor.identifier}
              </button>
            </li>
          ))}
          <li className="flex shrink-0 items-center" aria-current="page">
            <Slash />
            <Tooltip content={copiedId ? "Copied!" : "Copy task ID"} side="bottom">
              <button
                type="button"
                onClick={() => void handleCopyIdentifier()}
                aria-label={`Copy identifier ${task.identifier}`}
                className="flex h-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1 text-ink tabular-nums hover:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-2 pointer-coarse:text-[length:var(--tb-text-body)]"
              >
                <span>{task.identifier}</span>
                {copiedId ? (
                  <Check
                    className="h-3 w-3 text-success pointer-coarse:h-4 pointer-coarse:w-4"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy
                    className="h-3 w-3 text-ink-muted pointer-coarse:h-4 pointer-coarse:w-4"
                    aria-hidden="true"
                  />
                )}
              </button>
            </Tooltip>
          </li>
        </ol>
      </nav>

      <SaveStatusSlot />

      <div className="flex shrink-0 items-center gap-1 pointer-coarse:gap-0">
        <DropdownMenu onOpenChange={(open) => open && !gone && warmAgentPrompt(qc, task.id)}>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" iconOnly aria-label="Task actions">
              <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {canAttach && (
              <DropdownMenuItem onSelect={() => pick("task")}>
                <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Attach file</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={gone} onSelect={onDuplicate}>
              <CopyPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Duplicate</span>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={gone || !canMoveBoard} onSelect={onOpenMove}>
              <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Move to board</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void handleCopyLink()}>
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy link</span>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={gone} onSelect={() => copyForAgent(task.id, { warmed: true })}>
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="flex-1">Copy for agent</span>
              <Kbd variant="plain">{keyOf("copyForAgent")}</Kbd>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem danger disabled={gone} onSelect={onDelete}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="flex-1">Delete</span>
              <Kbd variant="plain">{keyOf("delete")}</Kbd>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Tooltip content="Close" shortcut="Esc">
          <Button size="sm" variant="ghost" iconOnly aria-label="Close task pane" onClick={onClose}>
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

function Slash() {
  return (
    <span aria-hidden="true" className="px-0.5 text-ink-muted">
      /
    </span>
  );
}
