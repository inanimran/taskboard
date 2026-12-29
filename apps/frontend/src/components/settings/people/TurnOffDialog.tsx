import type { AdminUser } from "@taskboard/client";
import { useState } from "react";
import { errorMessage } from "../../../api/client";
import { useUpdateUser } from "../../../api/hooks";
import { useRequestGuard } from "../../../lib/requestGuard";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";

export function TurnOffDialog({
  user,
  onClose,
  onTurnedOff,
}: {
  user: AdminUser | null;
  onClose: () => void;
  onTurnedOff?: (user: AdminUser) => void;
}) {
  const updateUser = useUpdateUser();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    guard.cancel();
    updateUser.reset();
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (!user || updateUser.isPending) return;
    setError(null);
    const claim = guard.begin();
    if (!claim) return;
    try {
      const updated = await updateUser.mutateAsync({ id: user.id, patch: { disabled: true } });
      if (!claim.current()) return;
      toast({ title: `Turned off ${updated.username}` });
      if (onTurnedOff && (user.openTasks ?? 0) > 0) {
        guard.cancel();
        updateUser.reset();
        setError(null);
        onTurnedOff({ ...user, ...updated, disabled: true, openTasks: user.openTasks });
      } else {
        close();
      }
    } catch (err) {
      if (claim.current()) setError(errorMessage(err, "Could not turn off the account."));
    } finally {
      if (claim.current()) updateUser.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open && updateUser.isPending) return;
        if (!open) close();
      }}
    >
      {user && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">Turn off {user.username}?</DialogTitle>
            <DialogDescription>
              They will be signed out right away and their agent keys will stop working. Their tasks, comments
              and history stay. You can turn the account back on any time.
              {user.openTasks !== undefined
                ? user.openTasks > 0
                  ? ` ${user.username} still has ${user.openTasks} open ${user.openTasks === 1 ? "task" : "tasks"}. They stay with ${user.username} until someone reassigns them.`
                  : ` ${user.username} has no open tasks.`
                : ""}
              {user.role === "admin" && " Open links they created will also be revoked."}
            </DialogDescription>
          </DialogHeader>
          {error && <FormAlert>{error}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" autoFocus disabled={updateUser.isPending} onClick={close}>
              Cancel
            </Button>
            <Button variant="danger" loading={updateUser.isPending} onClick={() => void confirm()}>
              Turn off
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
