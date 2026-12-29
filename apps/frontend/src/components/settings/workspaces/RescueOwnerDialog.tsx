import type { ServerWorkspace } from "@taskboard/client";
import { useEffect, useState } from "react";
import { useOwnerCandidates, useServerRole, useSetOwner } from "../../../api/hooks";
import { Button, Spinner, useAccountToast } from "../../../ui";
import { ConfirmDialog } from "../ConfirmDialog";
import { FIELD_LABEL } from "../formStyles";
import { PersonSelect } from "./PersonSelect";

/** Gives a workspace whose owner is turned off to somebody else, without a look inside. */
export function RescueOwnerDialog({
  workspace,
  onClose,
}: {
  workspace: ServerWorkspace | null;
  onClose: () => void;
}) {
  const candidates = useOwnerCandidates(workspace?.id);
  const setOwner = useSetOwner();
  const isServerOwner = useServerRole() === "owner";
  const { toast } = useAccountToast();
  const [userId, setUserId] = useState<string | null>(null);
  const people = candidates.data ?? [];
  const picked = people.find((person) => person.id === userId);
  const isFromOutside = people.length > 0 && people.every((person) => !person.member);
  const isUpToOwner = candidates.data?.length === 0 && !isServerOwner;
  const name = workspace?.name ?? "";
  const whoCanTakeOver = isUpToOwner
    ? `There are no other active members in ${name}. Only the server owner can choose somebody from outside.`
    : isFromOutside
      ? `There are no other active members in ${name}. Pick any active account on this server to add them as owner.`
      : `The current owner, ${workspace?.owner.username}, is turned off. Pick an active member to take over as owner.`;
  const id = workspace?.id;

  // biome-ignore lint/correctness/useExhaustiveDependencies: another workspace starts with nobody picked
  useEffect(() => setUserId(null), [id]);

  return (
    <ConfirmDialog
      open={workspace !== null}
      title={`Choose a new owner for ${name}`}
      description={
        isServerOwner
          ? `${whoCanTakeOver} The new owner will see everything in this workspace.`
          : whoCanTakeOver
      }
      confirmLabel="Set new owner"
      disabled={!picked}
      failure="Could not set the new owner."
      onClose={onClose}
      onConfirm={async () => {
        if (!workspace || !picked) return;
        await setOwner.mutateAsync({ id: workspace.id, userId: picked.id });
        toast({ title: `${picked.username} is now the owner of ${name}` });
        onClose();
      }}
    >
      {candidates.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="alert" className="text-sm text-danger">
            Could not load who could take over.
          </p>
          <Button
            size="sm"
            variant="secondary"
            loading={candidates.isFetching}
            onClick={() => void candidates.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : !candidates.data ? (
        <div className="flex items-center gap-2 text-sm text-ink-secondary">
          <Spinner size="sm" />
          <span>Loading…</span>
        </div>
      ) : isUpToOwner ? null : (
        <>
          <label htmlFor="rescue-owner" className={FIELD_LABEL}>
            New owner
          </label>
          <PersonSelect
            id="rescue-owner"
            label="New owner"
            people={people}
            value={userId}
            onChange={setUserId}
            disabled={setOwner.isPending}
          />
        </>
      )}
    </ConfirmDialog>
  );
}
