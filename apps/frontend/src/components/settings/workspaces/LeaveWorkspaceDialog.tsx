import type { Workspace } from "@taskboard/client";
import { accountKeyOf } from "../../../api/accountKey";
import { useLeaveWorkspace, useMe } from "../../../api/hooks";
import { findScope, scopeKey } from "../../../api/scope";
import { forgetTexts, unsavedTexts } from "../../../lib/unsavedTexts";
import { useOptionalWorkspace } from "../../../lib/workspace";
import { useAccountToast } from "../../../ui";
import { ConfirmDialog } from "../ConfirmDialog";

export function LeaveWorkspaceDialog({
  workspace,
  onClose,
}: {
  workspace: Pick<Workspace, "id" | "name"> | null;
  onClose: () => void;
}) {
  const { data: me } = useMe();
  const leave = useLeaveWorkspace();
  const { toast } = useAccountToast();
  const isOnScreen = useOptionalWorkspace()?.id === workspace?.id;
  const account = accountKeyOf(me);
  const key = account && workspace ? scopeKey(account, workspace.id) : null;
  const hasTexts = key !== null && unsavedTexts(key).length > 0;
  const name = workspace?.name ?? "";

  return (
    <ConfirmDialog
      open={workspace !== null}
      title={`Leave ${name}?`}
      description={
        <>
          You will lose access to {name} and your agent keys there will stop working. Your tasks, comments,
          and history stay. You can only return with a new invite.
          {hasTexts && " Unsaved drafts in this workspace will be cleared."}
        </>
      }
      confirmLabel="Leave workspace"
      danger
      failure="Could not leave the workspace."
      onClose={onClose}
      onConfirm={async () => {
        if (!workspace || !key) return;
        const scope = findScope(key);
        if (scope) scope.leaving = "left";
        try {
          await leave.mutateAsync(workspace.id);
        } catch (error) {
          if (scope) scope.leaving = null;
          throw error;
        }
        onClose();
        // The one on screen is left by `WorkspaceRoute`, which clears its texts and says so.
        if (isOnScreen) return;
        forgetTexts(key);
        toast({ title: `Left ${name}` });
      }}
    />
  );
}
