import { useNavigate } from "@tanstack/react-router";
import type { Workspace } from "@taskboard/client";
import { accountKeyOf } from "../api/accountKey";
import type { Me } from "../api/me";
import { LeftBehindTexts } from "../components/LeftBehindTexts";
import { MinimalShell } from "../components/MinimalShell";
import { useBringBack } from "../components/settings/workspaces/useBringBack";
import { PageState } from "../components/states/PageState";
import { readLastWorkspace, startWorkspace } from "../lib/places";
import { Button } from "../ui";

/** For its members only: what happened to the workspace, and who can bring it back. */
export function ArchivedWorkspacePage({ workspace, me }: { workspace: Workspace; me: Me }) {
  const navigate = useNavigate();
  const { bringBack, pendingId } = useBringBack();
  const account = accountKeyOf(me);
  const isOwner = workspace.role === "owner";
  const next = startWorkspace(me.workspaces, readLastWorkspace(me.user?.id));
  return (
    <MinimalShell>
      <PageState
        className="mx-auto mt-8 max-sm:mt-2"
        title={`${workspace.name} is archived.`}
        description={
          isOwner
            ? "Its boards, tasks, and history are safe. Bring it back to go on working in it."
            : `Its boards, tasks, and history are safe. Only its owner, ${workspace.owner.username}, can bring it back.`
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {isOwner && (
              <Button
                variant="primary"
                loading={pendingId === workspace.id}
                onClick={() => void bringBack(workspace, { quiet: true })}
              >
                Bring back
              </Button>
            )}
            {next && (
              <Button
                variant={isOwner ? "secondary" : "primary"}
                className="max-w-full"
                onClick={() =>
                  void navigate({
                    to: "/$workspaceSlug",
                    params: { workspaceSlug: next.slug },
                    search: {},
                  })
                }
              >
                <span className="truncate">Go to {next.name}</span>
              </Button>
            )}
          </div>
        }
      />
      {account && <LeftBehindTexts account={account} me={me} />}
    </MinimalShell>
  );
}
