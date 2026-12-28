import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useArchivedBoards, useMe } from "../../api/hooks";
import { TopBarRow, useTopBar } from "../../components/AppShell";
import { cn } from "../../lib/cn";
import {
  canViewSharedSettings,
  type SettingsSection,
  settingsSections,
  showsMemberArchivedLink,
} from "../../lib/settingsSections";

const SECTION_LABELS: Record<SettingsSection, string> = {
  account: "Account",
  preferences: "Preferences",
  keys: "Agent keys",
  general: "General",
  people: "People",
  archived: "Archived boards",
};

function sectionPath(section: SettingsSection): string {
  return `/settings/${section}`;
}

function activeSection(pathname: string): SettingsSection | null {
  const match = /^\/settings\/(account|preferences|keys|general|people|archived)$/.exec(pathname);
  return (match?.[1] as SettingsSection | undefined) ?? null;
}

export function SettingsLayout() {
  useTopBar("Settings");
  const { data: me } = useMe();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const role = me?.user?.role ?? null;
  const sections = settingsSections(role);
  const sharedAllowed = canViewSharedSettings(role);
  const archived = useArchivedBoards({ enabled: Boolean(role) && !sharedAllowed });
  const archivedCount = archived?.length ?? 0;
  const active = activeSection(pathname);
  const showArchived = showsMemberArchivedLink(role, archivedCount);

  useEffect(() => {
    if (active === "general" || active === "people") {
      if (!sharedAllowed) void navigate({ to: "/settings/account", replace: true });
    }
  }, [active, sharedAllowed, navigate]);

  if ((active === "general" || active === "people") && !sharedAllowed) return null;

  const navLink = (section: SettingsSection) => {
    const isActive = active === section;
    return (
      <Link
        key={section}
        to={sectionPath(section)}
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
          personal={sections.personal}
          shared={sections.shared}
          showArchived={showArchived}
        />
      </TopBarRow>
      <div className="mx-auto flex max-w-4xl items-start gap-8">
        <nav aria-label="Settings" className="sticky top-0 hidden w-44 shrink-0 flex-col gap-0.5 md:flex">
          {sharedAllowed && (
            <div className="px-2 pb-1 text-2xs font-medium uppercase tracking-wider text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              Personal
            </div>
          )}
          <div className="flex flex-col gap-0.5">{sections.personal.map(navLink)}</div>
          {showArchived && <div className="mt-4 flex flex-col gap-0.5">{navLink("archived")}</div>}
          {sections.shared.length > 0 && (
            <div className="mt-4 flex flex-col gap-0.5">
              <div className="px-2 pb-1 text-2xs font-medium uppercase tracking-wider text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                Shared
              </div>
              {sections.shared.map(navLink)}
            </div>
          )}
        </nav>
        <div className="min-w-0 max-w-2xl flex-1">
          <Outlet />
        </div>
      </div>
    </>
  );
}

function SettingsTabs({
  active,
  personal,
  shared,
  showArchived,
}: {
  active: SettingsSection | null;
  personal: SettingsSection[];
  shared: SettingsSection[];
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
        to={sectionPath(section)}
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
      {personal.map(tab)}
      {showArchived && tab("archived")}
      {shared.length > 0 && (
        <>
          <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          {shared.map(tab)}
        </>
      )}
    </nav>
  );
}
