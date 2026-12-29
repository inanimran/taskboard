import { type ReactNode, useState } from "react";
import { useMe, useUsers } from "../../../api/hooks";
import { useWorkspace } from "../../../lib/workspace";
import { Button } from "../../../ui";
import { CARD_CLASS, CARD_TITLE_CLASS } from "../formStyles";
import { ArchiveWorkspaceDialog } from "./ArchiveWorkspaceDialog";
import { HandOverWorkspaceDialog } from "./HandOverWorkspaceDialog";
import { LeaveWorkspaceDialog } from "./LeaveWorkspaceDialog";

const DANGER = "text-danger! hover:bg-danger-soft! hover:text-danger!";

function Row({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 last:pb-0">
      <div className="min-w-0 flex-1 basis-60">
        <h3 className="text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]">
          {title}
        </h3>
        <p className="mt-0.5 break-words text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          {text}
        </p>
      </div>
      {children}
    </li>
  );
}

/** What ends somebody's part in the workspace: for its owner handing over or archiving it, for an admin leaving. */
export function OwnershipSection() {
  const workspace = useWorkspace();
  const { data: me } = useMe();
  const { data: users = [] } = useUsers();
  const [dialog, setDialog] = useState<"hand-over" | "archive" | "leave" | null>(null);
  const { name } = workspace;
  const isOwner = workspace.role === "owner";
  const others = users.filter((user) => !user.disabled && user.id !== me?.user?.id);
  const close = () => setDialog(null);

  return (
    <section className={CARD_CLASS}>
      <h2 className={CARD_TITLE_CLASS}>{isOwner ? "Ownership and archive" : "Membership"}</h2>
      <ul className="mt-3 divide-y divide-border border-t border-border">
        {isOwner ? (
          <>
            <Row
              title="Hand over ownership"
              text={`Transfer ownership of ${name} to another active member. You will become an admin.`}
            >
              <div className="flex items-center gap-2">
                {others.length === 0 && (
                  <span className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                    Add another member first
                  </span>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={others.length === 0}
                  onClick={() => setDialog("hand-over")}
                >
                  Hand over…
                </Button>
              </div>
            </Row>
            <Row
              title="Archive workspace"
              text={`Hide ${name} from everyone. Tasks, boards, and history stay safe and you can bring it back any time.`}
            >
              <Button size="sm" variant="ghost" className={DANGER} onClick={() => setDialog("archive")}>
                Archive…
              </Button>
            </Row>
          </>
        ) : (
          <Row title="Leave workspace" text={`You will lose access to ${name} until invited back.`}>
            <Button size="sm" variant="ghost" className={DANGER} onClick={() => setDialog("leave")}>
              Leave…
            </Button>
          </Row>
        )}
      </ul>
      {!isOwner && (
        <p className="mt-3 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          Only the workspace owner can hand over or archive this workspace.
        </p>
      )}
      <HandOverWorkspaceDialog
        open={dialog === "hand-over"}
        workspace={workspace}
        people={others}
        onClose={close}
      />
      <ArchiveWorkspaceDialog open={dialog === "archive"} workspace={workspace} onClose={close} />
      <LeaveWorkspaceDialog workspace={dialog === "leave" ? workspace : null} onClose={close} />
    </section>
  );
}
