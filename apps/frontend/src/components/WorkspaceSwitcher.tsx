import { Link } from "@tanstack/react-router";
import type { Workspace } from "@taskboard/client";
import { canManageAccount, canManageMember } from "@taskboard/core/browser";
import { Archive, Check, ChevronsUpDown, Plus, Search, Settings, X } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { useMe, useServerRole } from "../api/hooks";
import { cn } from "../lib/cn";
import type { DayRingState } from "../lib/dayRing";
import { ownArchivedWorkspaces } from "../lib/places";
import { useCoarsePointer } from "../lib/useMediaQuery";
import { useWorkspace } from "../lib/workspace";
import { filterWorkspaces, SWITCHER_SEARCH_FROM, sameNamed, sortWorkspaces } from "../lib/workspaceLogic";
import { Input, Popover, PopoverContent, PopoverList, PopoverTrigger, Tooltip } from "../ui";
import { DayRing } from "./DayRing";
import { WorkspaceMark } from "./WorkspaceMark";
import { WorkspaceName } from "./WorkspaceName";

export type SwitcherActions = {
  /** The active workspaces of the person. */
  workspaces: Workspace[];
  onNewWorkspace: () => void;
  onArchivedWorkspaces: () => void;
};

/** Whether there is anything to open from the workspace's name, and what. */
export function useSwitcher(workspaces: readonly Workspace[]) {
  const { data: me } = useMe();
  const serverRole = useServerRole();
  const archived = ownArchivedWorkspaces(me?.workspaces);
  const canCreate = canManageAccount(serverRole, "member");
  const several = workspaces.length > 1;
  return { several, canCreate, archived, hasMenu: several || canCreate || archived.length > 0 };
}

const ROW =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink outline-none hover:bg-surface-hover focus-visible:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]";
/** For a name with its address below. */
const TALL_ROW = "h-auto! min-h-10 py-1 pointer-coarse:min-h-[var(--tb-row-h)]";
const ICON =
  "h-3.5 w-3.5 shrink-0 text-ink-muted pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]";

/** The person's workspaces and what can be done about them, in a popover or folded out in the drawer. */
function SwitcherPanel({
  workspaces,
  onNewWorkspace,
  onArchivedWorkspaces,
  onDone,
}: SwitcherActions & { onDone: () => void }) {
  const current = useWorkspace();
  const { canCreate, archived } = useSwitcher(workspaces);
  const coarse = useCoarsePointer();
  const [query, setQuery] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  const searchable = workspaces.length >= SWITCHER_SEARCH_FROM;
  const sorted = useMemo(() => sortWorkspaces(workspaces), [workspaces]);
  const clashing = useMemo(() => sameNamed(workspaces), [workspaces]);
  const found = searchable ? filterWorkspaces(sorted, query) : sorted;
  const canSetUp = canManageMember(current.role, "member");

  const onKeyDown = (event: KeyboardEvent) => {
    const inSearch = event.target instanceof HTMLInputElement;
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && inSearch) {
      event.preventDefault();
      panelRef.current?.querySelector<HTMLElement>("[data-workspace-row]")?.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (inSearch && (event.key === "Home" || event.key === "End")) return;
    const rows = [...(panelRef.current?.querySelectorAll<HTMLElement>("[data-switcher-row]") ?? [])];
    if (rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? rows.length - 1
          : event.key === "ArrowDown"
            ? Math.min(rows.length - 1, at + 1)
            : Math.max(0, at - 1);
    rows[next]?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: moves the focus between the rows inside
    <div ref={panelRef} onKeyDown={onKeyDown} className="space-y-2">
      {searchable && (
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
          <Input
            // On touch the keyboard would cover the list.
            autoFocus={!coarse}
            aria-label="Search workspaces"
            placeholder="Search workspaces…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-7! pr-7! pointer-coarse:pl-9! pointer-coarse:pr-12!"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="absolute right-0.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:right-0 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {found.length === 0 ? (
        <p className="py-3 text-center text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          No workspaces match “{query.trim()}”.
        </p>
      ) : (
        <PopoverList className="last:mb-0! last:pb-0!">
          {found.map((workspace) => {
            const isCurrent = workspace.id === current.id;
            return (
              <Link
                key={workspace.id}
                to="/$workspaceSlug"
                params={{ workspaceSlug: workspace.slug }}
                search={{}}
                onClick={onDone}
                data-switcher-row=""
                data-workspace-row=""
                aria-current={isCurrent ? "true" : undefined}
                className={cn(ROW, isCurrent && "font-medium", clashing.has(workspace.id) && TALL_ROW)}
              >
                <WorkspaceMark workspace={workspace} />
                <WorkspaceName workspace={workspace} isClashing={clashing.has(workspace.id)} />
                {isCurrent && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="On screen now" />
                )}
              </Link>
            );
          })}
        </PopoverList>
      )}
      {(canSetUp || archived.length > 0 || canCreate) && (
        <div className="space-y-0.5 border-t border-border pt-1">
          {canSetUp && (
            <Link
              to="/$workspaceSlug/settings/general"
              params={{ workspaceSlug: current.slug }}
              search={{}}
              onClick={onDone}
              data-switcher-row=""
              className={ROW}
            >
              <Settings className={ICON} aria-hidden="true" />
              <span>Workspace settings</span>
            </Link>
          )}
          {archived.length > 0 && (
            <button
              type="button"
              data-switcher-row=""
              onClick={() => {
                onDone();
                onArchivedWorkspaces();
              }}
              className={ROW}
            >
              <Archive className={ICON} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">Archived workspaces</span>
              <span className="text-2xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                {archived.length}
              </span>
            </button>
          )}
          {canCreate && (
            <button
              type="button"
              data-switcher-row=""
              onClick={() => {
                onDone();
                onNewWorkspace();
              }}
              className={ROW}
            >
              <Plus className={ICON} aria-hidden="true" />
              <span>New workspace</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SwitcherPopover({ trigger, ...actions }: SwitcherActions & { trigger: ReactNode }) {
  const [open, setOpen] = useState(false);
  // A dialog opened from here takes the focus itself.
  const keepsFocus = useRef(false);
  const opensDialog = (run: () => void) => () => {
    keepsFocus.current = true;
    run();
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        keepsFocus.current = false;
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-64 max-w-[calc(100vw-24px)] p-2 pointer-coarse:w-72"
        aria-label="Workspaces"
        onOpenAutoFocus={(event) => {
          const content = event.currentTarget as HTMLElement;
          if (content.querySelector("input") && !window.matchMedia("(pointer: coarse)").matches) return;
          event.preventDefault();
          content.querySelector<HTMLElement>("[aria-current]")?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (keepsFocus.current) event.preventDefault();
        }}
      >
        <SwitcherPanel
          {...actions}
          onNewWorkspace={opensDialog(actions.onNewWorkspace)}
          onArchivedWorkspaces={opensDialog(actions.onArchivedWorkspaces)}
          onDone={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

function Name({
  workspace,
  several,
  ring,
}: {
  workspace: Workspace;
  several: boolean;
  ring: DayRingState | undefined;
}) {
  return (
    <>
      {several ? (
        <>
          <WorkspaceMark workspace={workspace} className="pointer-coarse:hidden" />
          <WorkspaceMark workspace={workspace} size="lg" className="hidden! pointer-coarse:inline-flex!" />
        </>
      ) : (
        <DayRing day={ring} />
      )}
      <span className="truncate" title={workspace.name}>
        {workspace.name}
      </span>
    </>
  );
}

const NAME =
  "flex min-w-0 items-center gap-2 rounded-[var(--radius-md)] text-base font-semibold tracking-tight text-ink pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:gap-2.5 pointer-coarse:text-[length:var(--tb-text-heading)]";

/** The workspace's name at the top left. It opens the switcher when there is something to choose. */
export function SidebarSwitcher({ ring, ...actions }: SwitcherActions & { ring: DayRingState | undefined }) {
  const workspace = useWorkspace();
  const { several, hasMenu } = useSwitcher(actions.workspaces);
  const name = <Name workspace={workspace} several={several} ring={ring} />;
  if (!hasMenu) {
    return (
      <Link
        to="/$workspaceSlug"
        params={{ workspaceSlug: workspace.slug }}
        className={cn(NAME, "px-1 py-0.5 hover:text-accent")}
      >
        {name}
      </Link>
    );
  }
  return (
    <SwitcherPopover
      {...actions}
      trigger={
        <button
          type="button"
          aria-label={`${several ? "Switch workspace" : "Workspace menu"}: ${workspace.name}`}
          className={cn(
            NAME,
            "-ml-0.5 h-7 cursor-pointer px-1.5 hover:bg-surface-hover data-[state=open]:bg-surface-hover",
          )}
        >
          {name}
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
        </button>
      }
    />
  );
}

/** The same in the collapsed sidebar, as the first thing in its column. */
export function CompactSwitcher({ ring, ...actions }: SwitcherActions & { ring: DayRingState | undefined }) {
  const workspace = useWorkspace();
  const { several } = useSwitcher(actions.workspaces);
  const label = `${workspace.name} · ${several ? "Switch workspace" : "Workspace menu"}`;
  return (
    <div className="mb-1.5 flex justify-center border-b border-border pb-1.5">
      <Tooltip content={label} side="right">
        <span className="inline-flex">
          <SwitcherPopover
            {...actions}
            trigger={
              <button
                type="button"
                aria-label={label}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-md)] hover:bg-surface-hover data-[state=open]:bg-surface-hover"
              >
                {several ? <WorkspaceMark workspace={workspace} /> : <DayRing day={ring} />}
              </button>
            }
          />
        </span>
      </Tooltip>
    </div>
  );
}

/** On phones, beside the page's title: which workspace this is, and one tap to another. */
export function TopBarSwitcher(actions: SwitcherActions) {
  const workspace = useWorkspace();
  return (
    <SwitcherPopover
      {...actions}
      trigger={
        <button
          type="button"
          aria-label={`Switch workspace: ${workspace.name}`}
          className="tb-hit-40 mr-1 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] hover:bg-surface-hover md:hidden pointer-coarse:mr-2"
        >
          <WorkspaceMark workspace={workspace} size="sm" />
        </button>
      }
    />
  );
}

/** The top of the phone's drawer. The workspaces fold out below it, never as a popover over the drawer. */
export function DrawerSwitcher({
  ring,
  open,
  onOpenChange,
  workspaces,
}: {
  ring: DayRingState | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaces: Workspace[];
}) {
  const workspace = useWorkspace();
  const { several } = useSwitcher(workspaces);
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls="drawer-workspaces"
      aria-label={`${several ? "Switch workspace" : "Workspace menu"}: ${workspace.name}`}
      onClick={() => onOpenChange(!open)}
      className={cn(
        NAME,
        "-ml-0.5 min-w-0 flex-1 cursor-pointer px-1.5 hover:bg-surface-hover",
        open && "bg-surface-hover",
      )}
    >
      <Name workspace={workspace} several={several} ring={ring} />
      <ChevronsUpDown
        className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-muted pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
        aria-hidden="true"
      />
    </button>
  );
}

export function DrawerWorkspaces(props: SwitcherActions & { onDone: () => void }) {
  return (
    // The list takes its height from the space a popover has; here that is what leaves the navigation in reach.
    <div
      id="drawer-workspaces"
      className="shrink-0 border-b border-border bg-surface p-2 dark:bg-surface-subtle"
      style={{ "--radix-popover-content-available-height": "52dvh" } as CSSProperties}
    >
      <SwitcherPanel {...props} />
    </div>
  );
}
