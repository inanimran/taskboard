import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { LeftBehindTexts } from "../components/LeftBehindTexts";
import { MinimalShell, SessionWait } from "../components/MinimalShell";
import { readLastWorkspace, startWorkspace } from "../lib/places";
import { sectionAt, sectionPath } from "../lib/settingsSections";
import { useSession } from "../lib/useSession";

/** Settings of somebody who is in no workspace. Everybody else has them inside theirs. */
export function OutsideShell() {
  const { me, account, state, retry, retrying } = useSession();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const home = startWorkspace(me?.workspaces, readLastWorkspace(me?.user?.id));
  const slug = home?.slug;

  useEffect(() => {
    if (!slug) return;
    const section = sectionAt(pathname, null) ?? "account";
    void navigate({ href: sectionPath(section, slug), replace: true });
  }, [slug, pathname, navigate]);

  if (state !== "ready" || !me || !account || slug) {
    return (
      <SessionWait
        state={state === "unreachable" ? "unreachable" : "waiting"}
        retry={retry}
        retrying={retrying}
      />
    );
  }
  return (
    <MinimalShell>
      <Outlet />
      <LeftBehindTexts account={account} me={me} />
    </MinimalShell>
  );
}
