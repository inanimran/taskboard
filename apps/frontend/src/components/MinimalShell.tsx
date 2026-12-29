import { Link, useNavigate } from "@tanstack/react-router";
import { Monitor, Moon, Sun } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { APP_NAME } from "../lib/appName";
import { useTheme } from "../lib/theme";
import { Button, Spinner, Tooltip } from "../ui";
import { DayRing } from "./DayRing";
import { ServerAway } from "./states/ServerAway";
import { TopBarContext } from "./TopBar";

/** The frame of pages that are in no workspace: the app's name, settings and the theme, no sidebar. */
export function MinimalShell({
  children,
  showSettings = true,
}: {
  children: ReactNode;
  showSettings?: boolean;
}) {
  const { mode, cycleMode } = useTheme();
  const navigate = useNavigate();
  const [rowContainer, setRowContainer] = useState<HTMLDivElement | null>(null);
  const setMeta = useCallback(() => {}, []);
  const topBar = useMemo(
    () => ({ setMeta, titleContainer: null, actionsContainer: null, rowContainer }),
    [setMeta, rowContainer],
  );
  const ThemeIcon = mode === "dark" ? Moon : mode === "light" ? Sun : Monitor;
  const themeLabel = `Theme: ${mode === "dark" ? "Dark" : mode === "light" ? "Light" : "System"}`;

  useEffect(() => {
    document.title = APP_NAME;
  }, []);

  return (
    <TopBarContext.Provider value={topBar}>
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-bg text-ink">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 bg-rail px-4 shadow-[inset_0_-1px_0_0_var(--tb-border)] pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-[max(4px,env(safe-area-inset-right))]">
          <Link
            to="/"
            className="flex min-w-0 items-center gap-2 rounded-[var(--radius-md)] py-0.5 text-base font-semibold tracking-tight text-ink hover:text-accent pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-heading)]"
          >
            <DayRing />
            <span className="truncate">{APP_NAME}</span>
          </Link>
          <div className="flex shrink-0 items-center gap-1 pointer-coarse:gap-0">
            {showSettings && (
              <Button variant="ghost" onClick={() => void navigate({ to: "/settings/account" })}>
                Settings
              </Button>
            )}
            <Tooltip content={themeLabel} side="bottom">
              <Button variant="ghost" iconOnly aria-label={themeLabel} onClick={cycleMode}>
                <ThemeIcon className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        </header>
        <div ref={setRowContainer} />
        <main className="min-h-0 flex-1 overflow-y-auto p-5 pointer-coarse:pr-[max(20px,env(safe-area-inset-right))] pointer-coarse:pb-[max(20px,env(safe-area-inset-bottom))] pointer-coarse:pl-[max(20px,env(safe-area-inset-left))]">
          {children}
        </main>
      </div>
    </TopBarContext.Provider>
  );
}

/** While nobody knows yet who is signed in, or the server is away. */
export function SessionWait({
  state,
  retry,
  retrying,
}: {
  state: "waiting" | "unreachable";
  retry: () => void;
  retrying: boolean;
}) {
  if (state === "unreachable") {
    return (
      <MinimalShell showSettings={false}>
        <ServerAway onRetry={retry} retrying={retrying} />
      </MinimalShell>
    );
  }
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg">
      <Spinner size="lg" label="Checking session" />
    </div>
  );
}
