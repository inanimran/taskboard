import { useNavigate } from "@tanstack/react-router";
import { accountKeyOf } from "../api/accountKey";
import type { Me } from "../api/me";
import { LeftBehindTexts } from "../components/LeftBehindTexts";
import { MinimalShell } from "../components/MinimalShell";
import { PageState } from "../components/states/PageState";
import { readLastWorkspace, startWorkspace } from "../lib/places";
import { Button } from "../ui";

/** The same for an address nobody has and for a workspace the person is not in. */
export function WorkspaceNotFoundPage({ me }: { me: Me }) {
  const navigate = useNavigate();
  const account = accountKeyOf(me);
  const next = startWorkspace(me.workspaces, readLastWorkspace(me.user?.id));
  return (
    <MinimalShell>
      <PageState
        className="mx-auto mt-8 max-sm:mt-2"
        title="There is no page here."
        description="The address may be wrong, or you may not have access to this workspace."
        action={
          <Button
            variant="primary"
            className="max-w-full"
            onClick={() =>
              void (next
                ? navigate({ to: "/$workspaceSlug", params: { workspaceSlug: next.slug }, search: {} })
                : navigate({ to: "/", search: {} }))
            }
          >
            <span className="truncate">Go to {next?.name ?? "Home"}</span>
          </Button>
        }
      />
      {account && <LeftBehindTexts account={account} me={me} />}
    </MinimalShell>
  );
}
