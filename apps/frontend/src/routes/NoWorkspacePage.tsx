import { useNavigate } from "@tanstack/react-router";
import { canManageAccount } from "@taskboard/core/browser";
import { Plus } from "lucide-react";
import { useState } from "react";
import type { Me } from "../api/me";
import { LeftBehindTexts } from "../components/LeftBehindTexts";
import { MinimalShell } from "../components/MinimalShell";
import { NewWorkspaceDialog } from "../components/NewWorkspaceDialog";
import { ArchivedWorkspaceRows } from "../components/settings/workspaces/ArchivedWorkspaceRows";
import { PageState } from "../components/states/PageState";
import { ownArchivedWorkspaces } from "../lib/places";
import { useSignOut } from "../lib/useSignOut";
import { Button } from "../ui";

/** For somebody who is in no workspace, or whose own are all archived: what they can do about it. */
export function NoWorkspacePage({ me, account }: { me: Me; account: string }) {
  const navigate = useNavigate();
  const { signOut, pending, confirmation } = useSignOut();
  const [creating, setCreating] = useState(false);
  const canCreate = canManageAccount(me.user?.serverRole ?? null, "member");
  const archived = ownArchivedWorkspaces(me.workspaces);
  const hasArchived = archived.length > 0;

  const description = hasArchived
    ? `Bring a workspace back to continue${canCreate ? " or create a new one" : ""}.`
    : canCreate
      ? "Create a workspace to start organizing tasks, or wait for an invite link."
      : "You aren’t a member of any workspace. Ask an admin for an invite link.";

  return (
    <MinimalShell>
      <PageState
        title={hasArchived ? "No active workspaces" : "No workspace yet"}
        description={description}
        className="mx-auto mt-8 max-sm:mt-2"
      >
        {hasArchived && (
          <ul className="mt-3 w-full divide-y divide-border rounded-[var(--radius-lg)] border border-border bg-surface px-4 py-1">
            <ArchivedWorkspaceRows
              workspaces={archived}
              primary
              onBroughtBack={({ slug }) =>
                void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: slug }, search: {} })
              }
            />
          </ul>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {canCreate ? (
            <>
              <Button variant={hasArchived ? "secondary" : "primary"} onClick={() => setCreating(true)}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create workspace</span>
              </Button>
              <Button
                variant={hasArchived ? "ghost" : "secondary"}
                onClick={() => void navigate({ to: "/settings/workspaces" })}
              >
                Server settings
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => void navigate({ to: "/settings/account" })}>
              Account settings
            </Button>
          )}
          {!canCreate && (
            <Button variant="ghost" loading={pending} onClick={signOut}>
              Sign out
            </Button>
          )}
        </div>
      </PageState>
      {confirmation}
      <NewWorkspaceDialog open={creating} onOpenChange={setCreating} />
      <LeftBehindTexts account={account} me={me} />
    </MinimalShell>
  );
}
