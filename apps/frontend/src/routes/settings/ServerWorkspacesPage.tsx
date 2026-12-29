import { Link, useNavigate } from "@tanstack/react-router";
import type { ServerWorkspace } from "@taskboard/client";
import { canManageAccount } from "@taskboard/core/browser";
import { ArrowRight, Link2, Plus, UserRoundCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMe, useServerRole, useServerWorkspaces } from "../../api/hooks";
import { NewWorkspaceDialog } from "../../components/NewWorkspaceDialog";
import { ListState } from "../../components/settings/ListState";
import { ListToolbar, NoMatches, TOOLBAR_FROM } from "../../components/settings/ListToolbar";
import { PageHeading } from "../../components/settings/PageHeading";
import { focusRow, RowMenu } from "../../components/settings/people/RowMenu";
import { ChangeWorkspaceAddressDialog } from "../../components/settings/workspaces/ChangeWorkspaceAddressDialog";
import { RescueOwnerDialog } from "../../components/settings/workspaces/RescueOwnerDialog";
import { WorkspaceMark } from "../../components/WorkspaceMark";
import { cn } from "../../lib/cn";
import { activeWorkspaces } from "../../lib/places";
import { filterWorkspaces, sortWorkspaces } from "../../lib/workspaceLogic";
import { Badge, Button } from "../../ui";

type Filter = "all" | "active" | "archived";
type WorkspacesDialog = { type: "address" | "owner"; workspace: ServerWorkspace } | { type: "new" } | null;

/** Which workspaces there are, for the server's owner and admins. Nothing here comes from inside one. */
export function ServerWorkspacesPage() {
  const { data: me } = useMe();
  const query = useServerWorkspaces(canManageAccount(useServerRole(), "member"));
  const [dialog, setDialog] = useState<WorkspacesDialog>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const workspaces = useMemo(() => sortWorkspaces(query.data ?? []), [query.data]);
  const mine = useMemo(
    () => new Set(activeWorkspaces(me?.workspaces).map((workspace) => workspace.id)),
    [me?.workspaces],
  );
  const archived = workspaces.filter((workspace) => workspace.archivedAt !== null).length;
  const active = workspaces.length - archived;
  const showToolbar = workspaces.length >= TOOLBAR_FROM;
  const visible = showToolbar
    ? filterWorkspaces(workspaces, search).filter(
        ({ archivedAt }) => filter === "all" || (archivedAt !== null) === (filter === "archived"),
      )
    : workspaces;

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 700);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const close = () => {
    if (dialog?.type === "new") requestAnimationFrame(() => newButtonRef.current?.focus());
    else if (dialog) focusRow(dialog.workspace.id);
    setDialog(null);
  };

  return (
    <div className="space-y-4 pb-6">
      <PageHeading
        title="Workspaces"
        count={
          query.data
            ? archived > 0
              ? `${active} active · ${archived} archived`
              : String(workspaces.length)
            : null
        }
        actions={
          <Button ref={newButtonRef} variant="primary" onClick={() => setDialog({ type: "new" })}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New workspace</span>
          </Button>
        }
      >
        <p>All workspaces on this server. You only see inside workspaces you belong to.</p>
      </PageHeading>

      {!query.data ? (
        <ListState
          noun="workspaces"
          failed={query.isError}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <section className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface">
          {showToolbar && (
            <ListToolbar
              search={search}
              onSearch={setSearch}
              searchLabel="Search workspaces"
              placeholder="Search name or address…"
              filter={filter}
              onFilter={setFilter}
              filters={[
                { value: "all", label: "All", count: workspaces.length },
                { value: "active", label: "Active", count: active },
                { value: "archived", label: "Archived", count: archived },
              ]}
            />
          )}
          <div className="hidden h-7 items-center gap-3 border-b border-border px-4 text-2xs font-medium uppercase tracking-wider text-ink-muted sm:flex">
            <span className="min-w-0 flex-1">Workspace</span>
            <span className="w-36 shrink-0">Owner</span>
            <span className="w-20 shrink-0">Status</span>
            <span className="w-7 shrink-0 pointer-coarse:w-11" />
          </div>
          {visible.length === 0 ? (
            <NoMatches
              text={
                workspaces.length === 0
                  ? "There are no workspaces yet."
                  : search
                    ? `No workspaces match “${search}”.`
                    : "No workspaces to show."
              }
              isFiltered={!search}
              onReset={() => {
                setSearch("");
                setFilter("all");
              }}
            />
          ) : (
            <ul className="divide-y divide-border">
              {visible.map((workspace) => (
                <WorkspaceRow
                  key={workspace.id}
                  workspace={workspace}
                  canOpen={mine.has(workspace.id)}
                  highlighted={highlightedId === workspace.id}
                  onChangeAddress={() => setDialog({ type: "address", workspace })}
                  onChooseOwner={() => setDialog({ type: "owner", workspace })}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      <NewWorkspaceDialog
        open={dialog?.type === "new"}
        onOpenChange={(open) => !open && close()}
        onCreated={(created) => setHighlightedId(created.id)}
      />
      <ChangeWorkspaceAddressDialog
        workspace={dialog?.type === "address" ? dialog.workspace : null}
        onClose={close}
      />
      <RescueOwnerDialog workspace={dialog?.type === "owner" ? dialog.workspace : null} onClose={close} />
    </div>
  );
}

function WorkspaceRow({
  workspace,
  canOpen,
  highlighted,
  onChangeAddress,
  onChooseOwner,
}: {
  workspace: ServerWorkspace;
  canOpen: boolean;
  highlighted: boolean;
  onChangeAddress: () => void;
  onChooseOwner: () => void;
}) {
  const navigate = useNavigate();
  const { id, name, slug, owner } = workspace;
  const isArchived = workspace.archivedAt !== null;
  const status = isArchived ? "Archived" : "Active";
  const nameClass = cn(
    "min-w-0 truncate text-sm font-medium pointer-coarse:text-[length:var(--tb-text-body)]",
    isArchived ? "text-ink-muted" : "text-ink",
  );
  const secondary = "text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]";
  return (
    <li
      className={cn(
        "relative flex items-start gap-3 px-3 py-2 transition-colors hover:bg-surface-hover/50 sm:items-center sm:px-4 pointer-coarse:min-h-[var(--tb-row-h)]",
        highlighted && "tb-row-settled",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <WorkspaceMark workspace={workspace} className="sm:mt-0 pointer-coarse:mt-3 sm:pointer-coarse:mt-0" />
        <div className="min-w-0 flex-1">
          <div className="flex min-h-5 min-w-0 items-center gap-1.5 max-sm:pointer-coarse:min-h-[var(--tb-control-h)]">
            {canOpen ? (
              <Link
                to="/$workspaceSlug"
                params={{ workspaceSlug: slug }}
                search={{}}
                className={cn(nameClass, "hover:text-accent hover:underline")}
                title={name}
              >
                {name}
              </Link>
            ) : (
              <span className={nameClass} title={name}>
                {name}
              </span>
            )}
            {isArchived && <Badge variant="neutral">Archived</Badge>}
          </div>
          <div className={cn(secondary, "truncate font-mono")} title={`/${slug}`}>
            /{slug}
          </div>
          <div className={cn(secondary, "mt-1 flex min-w-0 flex-wrap items-center gap-1.5 sm:hidden")}>
            <span className="min-w-0 truncate">Owner: {owner.username}</span>
            {owner.disabled && <Badge variant="neutral">Turned off</Badge>}
            <span aria-hidden="true">·</span>
            <span>{status}</span>
          </div>
        </div>
      </div>
      <div className="hidden w-36 shrink-0 items-center gap-1.5 sm:flex">
        <span
          className={cn("min-w-0 truncate text-sm", owner.disabled ? "text-ink-muted" : "text-ink")}
          title={owner.username}
        >
          {owner.username}
        </span>
        {owner.disabled && <Badge variant="neutral">Turned off</Badge>}
      </div>
      <span
        className={cn(
          "hidden w-20 shrink-0 text-xs sm:block",
          isArchived ? "text-ink-muted" : "text-ink-secondary",
        )}
      >
        {status}
      </span>
      <div className="flex w-7 shrink-0 justify-end pointer-coarse:w-11">
        <RowMenu
          id={id}
          name={name}
          items={[
            [
              ...(canOpen
                ? [
                    {
                      label: "Open workspace",
                      icon: ArrowRight,
                      instant: true,
                      onSelect: () =>
                        void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: slug }, search: {} }),
                    },
                  ]
                : []),
              { label: "Change address…", icon: Link2, onSelect: onChangeAddress },
              {
                label: "Choose new owner…",
                icon: UserRoundCheck,
                disabledReason: owner.disabled ? null : "Owner is active",
                onSelect: onChooseOwner,
              },
            ],
          ]}
        />
      </div>
    </li>
  );
}
