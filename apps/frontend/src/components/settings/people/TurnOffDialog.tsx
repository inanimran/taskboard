import type { AdminUser } from "@taskboard/client";
import { useState } from "react";
import { errorMessage } from "../../../api/client";
import { useUpdateUser } from "../../../api/hooks";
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

export function TurnOffDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const updateUser = useUpdateUser();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (!user || updateUser.isPending) return;
    setError(null);
    try {
      const updated = await updateUser.mutateAsync({ id: user.id, patch: { disabled: true } });
      toast({ title: `Turned off ${updated.username}` });
      onClose();
    } catch (err) {
      setError(errorMessage(err, "Could not turn off the account."));
    }
  };

  return (
    <Dialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open && updateUser.isPending) return;
        if (!open) {
          setError(null);
          onClose();
        }
      }}
    >
      {user && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">Turn off {user.username}?</DialogTitle>
            <DialogDescription>
              They will be signed out right away and their agent keys will stop working. Their tasks, comments
              and history stay. You can turn the account back on any time.
              {user.role === "admin" && " Open links they created will also be revoked."}
            </DialogDescription>
          </DialogHeader>
          {error && <FormAlert>{error}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" autoFocus disabled={updateUser.isPending} onClick={onClose}>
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
