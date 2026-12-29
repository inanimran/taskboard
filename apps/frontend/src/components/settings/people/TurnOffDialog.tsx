import type { Account } from "@taskboard/client";
import { useUpdateAccount } from "../../../api/hooks";
import { ownedWorkspacesText } from "../../../lib/peopleLogic";
import { useToast } from "../../../ui";
import { ConfirmDialog } from "../ConfirmDialog";

export function TurnOffDialog({
  account,
  owned,
  onClose,
}: {
  account: Account | null;
  /** The names of the workspaces they own. */
  owned: readonly string[];
  onClose: () => void;
}) {
  const update = useUpdateAccount();
  const { toast } = useToast();
  const ownedText = ownedWorkspacesText(owned);
  return (
    <ConfirmDialog
      open={account !== null}
      title={`Turn off ${account?.username}?`}
      description={
        <>
          They will be signed out right away and their agent keys will stop working across all workspaces.
          Their tasks, comments, and history stay. You can turn the account back on any time.
          {ownedText && ` ${ownedText}`}
          {account?.serverRole === "admin" && " Open reset links they created will also be revoked."}
        </>
      }
      confirmLabel="Turn off"
      danger
      failure="Could not turn off the account."
      onClose={onClose}
      onConfirm={async () => {
        if (!account) return;
        const updated = await update.mutateAsync({ id: account.id, patch: { disabled: true } });
        toast({ title: `Turned off ${updated.username}` });
        onClose();
      }}
    />
  );
}
