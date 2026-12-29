import type { Workspace } from "@taskboard/client";
import { useEffect, useState } from "react";
import { useHandOverWorkspace } from "../../../api/hooks";
import { useToast } from "../../../ui";
import { ConfirmDialog } from "../ConfirmDialog";
import { FIELD_LABEL } from "../formStyles";
import { type Choice, PersonSelect } from "./PersonSelect";

export function HandOverWorkspaceDialog({
  open,
  workspace,
  people,
  initialId = null,
  onClose,
}: {
  open: boolean;
  workspace: Pick<Workspace, "id" | "name">;
  /** The other active members. */
  people: readonly Choice[];
  initialId?: string | null;
  onClose: () => void;
}) {
  const handOver = useHandOverWorkspace();
  const { toast } = useToast();
  const [userId, setUserId] = useState<string | null>(initialId);
  const picked = people.find((person) => person.id === userId);

  useEffect(() => {
    if (open) setUserId(initialId);
  }, [open, initialId]);

  return (
    <ConfirmDialog
      open={open}
      title={`Hand over ${workspace.name}?`}
      description="Choose an active member to become the new owner. You will become an admin and will no longer be able to archive the workspace."
      confirmLabel="Hand over ownership"
      disabled={!picked}
      failure="Could not hand over the workspace."
      onClose={onClose}
      onConfirm={async () => {
        if (!picked) return;
        await handOver.mutateAsync({ id: workspace.id, userId: picked.id });
        toast({ title: `Handed over ${workspace.name} to ${picked.username}` });
        onClose();
      }}
    >
      <label htmlFor="hand-over-owner" className={FIELD_LABEL}>
        New owner
      </label>
      <PersonSelect
        id="hand-over-owner"
        label="New owner"
        people={people}
        value={userId}
        onChange={setUserId}
        placeholder="Choose a member…"
        searchLabel="Search members…"
        disabled={handOver.isPending}
      />
    </ConfirmDialog>
  );
}
