import type { AdminUser, Workspace } from "@taskboard/client";
import { useRemoveMember } from "../../../api/hooks";
import { useToast } from "../../../ui";
import { ConfirmDialog } from "../ConfirmDialog";

const openTasksText = ({ username, openTasks = 0 }: AdminUser): string =>
  openTasks > 0
    ? `${username} still has ${openTasks} open ${openTasks === 1 ? "task" : "tasks"}. They stay with ${username} until someone reassigns them.`
    : `${username} has no open tasks.`;

export function RemoveMemberDialog({
  user,
  workspace,
  onClose,
  onRemoved,
}: {
  user: AdminUser | null;
  workspace: Pick<Workspace, "name">;
  onClose: () => void;
  /** Called instead of `onClose` when tasks of theirs are left to look after. */
  onRemoved: (user: AdminUser) => void;
}) {
  const remove = useRemoveMember();
  const { toast } = useToast();
  return (
    <ConfirmDialog
      open={user !== null}
      title={`Remove ${user?.username} from ${workspace.name}?`}
      description={
        user && (
          <>
            They will lose access to {workspace.name} right away and their agent keys here will stop working.
            Their server account stays active. Their tasks, comments, and history stay. {openTasksText(user)}
            {user.role === "admin" && " Open invite links they created here will also be revoked."}
          </>
        )
      }
      confirmLabel="Remove member"
      danger
      failure="Could not remove the member."
      onClose={onClose}
      onConfirm={async () => {
        if (!user) return;
        await remove.mutateAsync(user.id);
        toast({ title: `Removed ${user.username} from ${workspace.name}` });
        if ((user.openTasks ?? 0) > 0) onRemoved(user);
        else onClose();
      }}
    />
  );
}
