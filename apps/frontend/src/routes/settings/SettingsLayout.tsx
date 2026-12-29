import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import type { UserRole } from "@taskboard/client";
import { Fragment, useEffect, useRef } from "react";
import { useArchivedBoards, useServerRole } from "../../api/hooks";
import { TopBarRow, useTopBar } from "../../components/TopBar";
import { cn } from "../../lib/cn";
import {
  canOpenSection,
  type SettingsGroups,
  type SettingsSection,
  sectionAt,
  sectionPath,
  settingsSections,
  showsMemberArchivedLink,
} from "../../lib/settingsSections";
import { useOptionalWorkspace } from "../../lib/workspace";

const SECTION_LABELS: Record<SettingsSection, string> = {
  account: "Account",
  preferences: "Preferences",
  keys: "Agent keys",
  archived: "Archived boards",
  general: "General",
  members: "Members",
  "server-accounts": "Accounts",
  "server-workspaces": "Workspaces",
};

/** Outside the page, "Accounts" and "Workspaces" alone would say too little. */
const TAB_TITLES: Record<SettingsSection, string> = {
  ...SECTION_LABELS,
  "server-accounts": "Server accounts",
  "server-workspaces": "Server workspaces",
};

const GROUPS: ReadonlyArray<{ key: keyof SettingsGroups; label: string }> = [
  { key: "personal", label: "Personal" },
  { key: "workspace", label: "Workspace" },
  { key: "server", label: "Server" },
];

/** Settings in up to three groups. What somebody has no right to is not there, nor by its address. */
export function SettingsLayout() {
  const workspace = useOptionalWorkspace();
  const slug = workspace?.slug ?? null;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  /** The page that is up, which stays until the next one is there, also when nobody may see it. */
  const shownPath = useRouterState({ select: (s) => s.matches.at(-1)?.pathname ?? s.location.pathname });
  const active = sectionAt(pathname, slug);
  const shown = sectionAt(shownPath, slug);
  const roles = { server: useServerRole(), workspace: workspace?.role ?? null };
  const sections = settingsSections(roles);
  const groups = GROUPS.filter(({ key }) => sections[key].length > 0);
  const navigate = useNavigate();
  const isAllowed = active === null || canOpenSection(active, roles);
  const accountPath = sectionPath("account", slug);
  useTopBar("Settings", active && isAllowed ? TAB_TITLES[active] : undefined);

  useEffect(() => {
    if (!isAllowed) void navigate({ href: accountPath, replace: true });
  }, [isAllowed, accountPath, navigate]);

  const showArchived = useShowsArchived(roles.workspace);
  if (!isAllowed) return null;

  const navLink = (section: SettingsSection) => {
    const isActive = active === section;
    return (
      <Link
        key={section}
        to={sectionPath(section, slug)}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "flex h-7 items-center rounded-[var(--radius-md)] px-2 text-sm transition-colors pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]",
          isActive
            ? "bg-surface-active font-medium text-ink"
            : "text-ink-secondary hover:bg-surface-hover hover:text-ink",
        )}
      >
        <span className="truncate">{SECTION_LABELS[section]}</span>
      </Link>
    );
  };

  return (
    <>
      <TopBarRow>
        <SettingsTabs
          active={active}
          slug={slug}
          groups={groups.map(({ key }) => sections[key])}
          showArchived={showArchived}
        />
      </TopBarRow>
      <div className="mx-auto flex max-w-4xl items-start gap-8">
        <nav aria-label="Settings" className="sticky top-0 hidden w-44 shrink-0 flex-col gap-4 md:flex">
          {groups.map(({ key, label }) => (
            <Fragment key={key}>
              <div className="flex flex-col gap-0.5">
                {groups.length > 1 && (
                  <div className="px-2 pb-1 text-2xs font-medium uppercase tracking-wider text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                    {label}
                  </div>
                )}
                {sections[key].map(navLink)}
              </div>
              {key === "personal" && showArchived && navLink("archived")}
            </Fragment>
          ))}
        </nav>
        <div className="min-w-0 max-w-2xl flex-1">
          {(shown === null || canOpenSection(shown, roles)) && <Outlet />}
        </div>
      </div>
    </>
  );
}

/** Members find the archived boards here, as they have no General page. */
function useShowsArchived(role: UserRole | null): boolean {
  const archived = useArchivedBoards({ enabled: role === "member" });
  return showsMemberArchivedLink(role, archived?.length ?? 0);
}

function SettingsTabs({
  active,
  slug,
  groups,
  showArchived,
}: {
  active: SettingsSection | null;
  slug: string | null;
  groups: SettingsSection[][];
  showArchived: boolean;
}) {
  const activeRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!active) return;
    activeRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [active]);

  const tab = (section: SettingsSection) => {
    const isActive = active === section;
    return (
      <Link
        key={section}
        ref={isActive ? activeRef : undefined}
        to={sectionPath(section, slug)}
        aria-current={isActive ? "page" : undefined}
        className={cn(
          "flex h-8 shrink-0 items-center rounded-[var(--radius-md)] px-2 text-sm font-medium whitespace-nowrap transition-colors pointer-coarse:h-11 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]",
          isActive
            ? "bg-surface-active text-ink"
            : "text-ink-secondary hover:bg-surface-hover hover:text-ink",
        )}
      >
        {SECTION_LABELS[section]}
      </Link>
    );
  };

  return (
    <nav
      aria-label="Settings"
      className="flex h-11 items-center gap-0.5 overflow-x-auto border-b border-border bg-rail px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden"
    >
      {groups.map((sections, index) => (
        <Fragment key={sections[0]}>
          {index > 0 && <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />}
          {sections.map(tab)}
          {index === 0 && showArchived && tab("archived")}
        </Fragment>
      ))}
    </nav>
  );
}
