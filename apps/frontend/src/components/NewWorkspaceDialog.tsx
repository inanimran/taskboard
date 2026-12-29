import { useNavigate } from "@tanstack/react-router";
import type { ServerWorkspace } from "@taskboard/client";
import { canManageAccount, slugFor } from "@taskboard/core/browser";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../api/client";
import { useAccounts, useCreateWorkspace, useMe, useServerRole } from "../api/hooks";
import {
  actionIdempotencyKey,
  IDEMPOTENCY_GONE_MESSAGE,
  type IdempotentAttempt,
  sendIdempotent,
} from "../api/idempotency";
import { focusField } from "../lib/focusField";
import { useRequestGuard } from "../lib/requestGuard";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useAccountToast,
} from "../ui";
import { FormAlert } from "./FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "./settings/formStyles";
import { AddressField, addressProblem, refusedAddress } from "./settings/workspaces/AddressField";
import { PersonSelect } from "./settings/workspaces/PersonSelect";

export function NewWorkspaceDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** For a workspace of somebody else, which stays closed to whoever made it. */
  onCreated?: (workspace: ServerWorkspace) => void;
}) {
  const { data: me } = useMe();
  const allowed = canManageAccount(useServerRole(), "member");
  const { data: accounts = [] } = useAccounts(open && allowed);
  const create = useCreateWorkspace();
  const navigate = useNavigate();
  const { toast } = useAccountToast();
  const guard = useRequestGuard();
  const nameRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const attempt = useRef<IdempotentAttempt | null>(null);
  const [name, setName] = useState("");
  /** Null while the address follows the name. */
  const [typedAddress, setTypedAddress] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const meId = me?.user?.id ?? "";
  const people = accounts.filter((account) => !account.disabled);
  const owner = people.find((person) => person.id === (ownerId ?? meId));
  const address = typedAddress ?? (name.trim() ? slugFor(name) : "");
  const isForSomebodyElse = owner !== undefined && owner.id !== meId;

  useEffect(() => {
    if (!open) return;
    setName("");
    setTypedAddress(null);
    setOwnerId(null);
    setNameError(null);
    setAddressError(null);
    setFormError(null);
    attempt.current = null;
  }, [open]);

  const close = () => {
    guard.cancel();
    create.reset();
    onOpenChange(false);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    setFormError(null);
    const noName = name.trim() ? null : "Enter a workspace name.";
    const badAddress = noName && !address ? null : addressProblem(address);
    setNameError(noName);
    setAddressError(badAddress);
    if (noName) return focusField(nameRef.current);
    if (badAddress) return focusField(addressRef.current);

    const input = { name: name.trim(), slug: address, ...(isForSomebodyElse ? { ownerId: owner.id } : {}) };
    const claim = guard.begin();
    if (!claim) return;
    const action = JSON.stringify(input);
    attempt.current = actionIdempotencyKey(attempt.current, action);
    try {
      const result = await sendIdempotent(
        attempt.current.key,
        (key) => {
          if (claim.current()) attempt.current = { action, key };
        },
        (idempotencyKey) => create.mutateAsync({ ...input, idempotencyKey }),
      );
      if (!claim.current()) return;
      if (!result.ok) {
        const refused = refusedAddress(result.error);
        if (result.gone) setFormError(IDEMPOTENCY_GONE_MESSAGE);
        else if (refused) {
          setAddressError(refused);
          focusField(addressRef.current);
        } else setFormError(errorMessage(result.error, "Could not create the workspace. Try again."));
        return;
      }
      const created = result.value;
      close();
      if (isForSomebodyElse) {
        toast({ title: `Created workspace “${created.name}” for ${owner.username}` });
        onCreated?.(created);
        return;
      }
      toast({ title: `Created workspace “${created.name}”` });
      void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: created.slug }, search: {} });
    } finally {
      if (claim.current()) create.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !create.isPending) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New workspace</DialogTitle>
          <DialogDescription>
            A separate space with its own boards, members, and agent keys.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
          <div>
            <label htmlFor="new-workspace-name" className={FIELD_LABEL}>
              Name
            </label>
            <Input
              ref={nameRef}
              id="new-workspace-name"
              name="workspace-name"
              autoComplete="off"
              autoFocus
              maxLength={100}
              placeholder="e.g. Northstar Labs, Personal"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(null);
                if (!typedAddress) {
                  setTypedAddress(null);
                  setAddressError(null);
                }
              }}
              invalid={Boolean(nameError)}
              disabled={create.isPending}
            />
            {nameError && (
              <p role="alert" className={FIELD_ERROR}>
                {nameError}
              </p>
            )}
          </div>
          <AddressField
            ref={addressRef}
            id="new-workspace-address"
            value={address}
            onChange={(value) => {
              setTypedAddress(value);
              setAddressError(null);
            }}
            // An emptied field follows the name again, but not while a new address is being typed.
            onBlur={() => setTypedAddress((value) => value || null)}
            error={addressError}
            disabled={create.isPending}
          />
          {people.length > 1 && (
            <div>
              <label htmlFor="new-workspace-owner" className={FIELD_LABEL}>
                Owner
              </label>
              <PersonSelect
                id="new-workspace-owner"
                label="Owner"
                people={people}
                value={owner?.id ?? null}
                meId={meId}
                onChange={setOwnerId}
                disabled={create.isPending}
              />
              {isForSomebodyElse && (
                <p className={FIELD_HINT}>
                  You won’t be a member of this workspace. Only {owner.username} can see inside or invite you.
                </p>
              )}
            </div>
          )}
          {formError && <FormAlert>{formError}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" disabled={create.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={create.isPending}>
              Create workspace
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
