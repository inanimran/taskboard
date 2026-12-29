import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { SessionWait } from "../components/MinimalShell";
import { readLastWorkspace, startWorkspace } from "../lib/places";
import { useSession } from "../lib/useSession";
import { NoWorkspacePage } from "./NoWorkspacePage";

/** `/` itself: on to the workspace used last, or a page for somebody who is in none. */
export function StartPage() {
  const { me, account, state, retry, retrying } = useSession();
  const navigate = useNavigate();
  const slug = startWorkspace(me?.workspaces, readLastWorkspace(me?.user?.id))?.slug;

  useEffect(() => {
    if (!slug) return;
    void navigate({
      to: "/$workspaceSlug",
      params: { workspaceSlug: slug },
      search: (prev) => prev,
      replace: true,
    });
  }, [slug, navigate]);

  if (state !== "ready" || !me || !account || slug) {
    return (
      <SessionWait
        state={state === "unreachable" ? "unreachable" : "waiting"}
        retry={retry}
        retrying={retrying}
      />
    );
  }
  return <NoWorkspacePage me={me} account={account} />;
}
