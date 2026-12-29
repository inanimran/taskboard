import { Link } from "@tanstack/react-router";
import type { Workspace } from "@taskboard/client";
import { useState } from "react";
import { useMe } from "../../../api/hooks";
import { roleLabel } from "../../../lib/peopleLogic";
import { activeWorkspaces, ownArchivedWorkspaces } from "../../../lib/places";
import { useOptionalWorkspace } from "../../../lib/workspace";
import { sortWorkspaces } from "../../../lib/workspaceLogic";
import { Badge, Button } from "../../../ui";
import { WorkspaceMark } from "../../WorkspaceMark";
import { CARD_CLASS, CARD_TITLE_CLASS } from "../formStyles";
import { ArchivedWorkspaceRows } from "./ArchivedWorkspaceRows";
import { LeaveWorkspaceDialog } from "./LeaveWorkspaceDialog";

/** The workspaces somebody is in, to leave or bring back. Nothing for who owns their only one. */
export function OwnWorkspacesSection() {
  const { data: me } = useMe();
  const current = useOptionalWorkspace();
  const [leaving, setLeaving] = useState<Workspace | null>(null);
  const active = sortWorkspaces(activeWorkspaces(me?.workspaces));
  const archived = ownArchivedWorkspaces(me?.workspaces);
  const isPlain = active.length <= 1 && archived.length === 0 && (active[0]?.role ?? "owner") === "owner";
  if (isPlain) return null;

  return (
    <section className={CARD_CLASS}>
      <h2 className={CARD_TITLE_CLASS}>Workspaces</h2>
      <ul className="mt-3 divide-y divide-border border-t border-border [&>li:last-child]:pb-0">
        {active.map((workspace) => (
          <li
            key={workspace.id}
            className="flex min-w-0 items-center gap-2 py-2 pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:gap-2.5"
          >
            <WorkspaceMark workspace={workspace} />
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
              {workspace.id === current?.id ? (
                <span
                  className="min-w-0 truncate text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
                  title={workspace.name}
                >
                  {workspace.name}
                </span>
              ) : (
                <Link
                  to="/$workspaceSlug"
                  params={{ workspaceSlug: workspace.slug }}
                  search={{}}
                  className="min-w-0 truncate text-sm font-medium text-ink hover:text-accent hover:underline pointer-coarse:text-[length:var(--tb-text-body)]"
                  title={workspace.name}
                >
                  {workspace.name}
                </Link>
              )}
              <span
                className="min-w-0 truncate font-mono text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
                title={`/${workspace.slug}`}
              >
                /{workspace.slug}
              </span>
            </div>
            {workspace.role === "owner" ? (
              <Badge variant="neutral" className="shrink-0 text-ink!">
                Owner
              </Badge>
            ) : (
              <>
                <span className="shrink-0 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                  {roleLabel(workspace.role)}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Leave ${workspace.name}`}
                  className="text-danger! hover:bg-danger-soft! hover:text-danger!"
                  onClick={() => setLeaving(workspace)}
                >
                  Leave
                </Button>
              </>
            )}
          </li>
        ))}
        <ArchivedWorkspaceRows workspaces={archived} badge />
      </ul>
      <LeaveWorkspaceDialog workspace={leaving} onClose={() => setLeaving(null)} />
    </section>
  );
}
