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

export function RoleDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const updateUser = useUpdateUser();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const toAdmin = user?.role !== "admin";

  const close = () => {
    guard.cancel();
    updateUser.reset();
    setError(null);
    onClose();
  };

  const confirm = async () => {
    if (!user || updateUser.isPending) return;
    setError(null);
    const nextRole = toAdmin ? "admin" : "member";
    const claim = guard.begin();
    if (!claim) return;
    try {
      const updated = await updateUser.mutateAsync({ id: user.id, patch: { role: nextRole } });
      if (!claim.current()) return;
      toast({
        title: toAdmin ? `${updated.username} is now an admin` : `${updated.username} is now a member`,
      });
      close();
    } catch (err) {
      if (claim.current()) setError(errorMessage(err, "Could not change the role."));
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
            <DialogTitle className="break-words">
              {toAdmin ? `Make ${user.username} an admin?` : `Make ${user.username} a member?`}
            </DialogTitle>
            <DialogDescription>
              {toAdmin
                ? "Admins can add and manage members, revoke member agent keys, and change shared settings."
                : "They will no longer manage people or shared settings. Any open links they created will stop working."}
            </DialogDescription>
          </DialogHeader>
          {error && <FormAlert>{error}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" autoFocus disabled={updateUser.isPending} onClick={close}>
              Cancel
            </Button>
            <Button variant="primary" loading={updateUser.isPending} onClick={() => void confirm()}>
              {toAdmin ? "Make admin" : "Make member"}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
