import type { Workspace } from "@taskboard/client";
import { cn } from "../../../lib/cn";
import { sameNamed, sortWorkspaces } from "../../../lib/workspaceLogic";
import { Badge, Button } from "../../../ui";
import { WorkspaceMark } from "../../WorkspaceMark";
import { WorkspaceName } from "../../WorkspaceName";
import { useBringBack } from "./useBringBack";

/** The archived workspaces somebody owns, each with the button that brings it back. */
export function ArchivedWorkspaceRows({
  workspaces,
  primary = false,
  badge = false,
  onBroughtBack,
}: {
  workspaces: readonly Workspace[];
  /** On a page that has nothing else to do, the first button is its main one. */
  primary?: boolean;
  badge?: boolean;
  onBroughtBack?: (workspace: Workspace) => void;
}) {
  const { bringBack, pendingId } = useBringBack();
  const clashing = sameNamed(workspaces);
  return sortWorkspaces(workspaces).map((workspace, index) => (
    <li
      key={workspace.id}
      className="flex items-center gap-2 py-2 pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:gap-2.5"
    >
      <WorkspaceMark workspace={workspace} />
      <span
        className={cn(
          "flex min-w-0 text-sm font-medium pointer-coarse:text-[length:var(--tb-text-body)]",
          badge ? "text-ink-muted" : "text-ink",
        )}
      >
        <WorkspaceName workspace={workspace} isClashing={clashing.has(workspace.id)} />
      </span>
      {badge && <Badge variant="neutral">Archived</Badge>}
      <Button
        size="sm"
        variant={primary && index === 0 ? "primary" : "secondary"}
        className="ml-auto"
        aria-label={`Bring back ${workspace.name}`}
        loading={pendingId === workspace.id}
        onClick={async () => {
          if (await bringBack(workspace)) onBroughtBack?.(workspace);
        }}
      >
        Bring back
      </Button>
    </li>
  ));
}
