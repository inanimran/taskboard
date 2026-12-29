import { useEffect } from "react";
import { useMe } from "../../../api/hooks";
import { ownArchivedWorkspaces } from "../../../lib/places";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../ui";
import { ArchivedWorkspaceRows } from "./ArchivedWorkspaceRows";

export function ArchivedWorkspacesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: me } = useMe();
  const archived = ownArchivedWorkspaces(me?.workspaces);
  const isEmpty = archived.length === 0;

  useEffect(() => {
    if (open && isEmpty) onOpenChange(false);
  }, [open, isEmpty, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Archived workspaces</DialogTitle>
          <DialogDescription>
            Bring one back and its members and agent keys work again right away.
          </DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border">
          <ArchivedWorkspaceRows workspaces={archived} />
        </ul>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
