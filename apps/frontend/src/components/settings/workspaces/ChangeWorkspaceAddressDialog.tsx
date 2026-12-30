import type { Workspace } from "@taskboard/client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { useChangeAddress } from "../../../api/hooks";
import { focusField } from "../../../lib/focusField";
import { useRequestGuard } from "../../../lib/requestGuard";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useAccountToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { DIALOG_FORM } from "../formStyles";
import { AddressField, addressProblem, refusedAddress } from "./AddressField";

/** A page of the workspace itself follows to the new address by itself, see `WorkspaceRoute`. */
export function ChangeWorkspaceAddressDialog({
  workspace,
  onClose,
}: {
  workspace: Pick<Workspace, "id" | "name" | "slug"> | null;
  onClose: () => void;
}) {
  const change = useChangeAddress();
  const { toast } = useAccountToast();
  const guard = useRequestGuard();
  const inputRef = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const id = workspace?.id;
  const slug = workspace?.slug ?? "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: only opening it fills the field, not a change meanwhile
  useEffect(() => {
    if (!id) return;
    setAddress(slug);
    setAddressError(null);
    setFormError(null);
  }, [id]);

  const close = () => {
    guard.cancel();
    change.reset();
    onClose();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace || change.isPending) return;
    const problem = addressProblem(address);
    setAddressError(problem);
    setFormError(null);
    if (problem) return focusField(inputRef.current);
    if (address === workspace.slug) return close();
    const claim = guard.begin();
    if (!claim) return;
    try {
      const updated = await change.mutateAsync({ id: workspace.id, slug: address });
      toast({ title: `Changed address to /${updated.slug}` });
      if (claim.current()) close();
    } catch (error) {
      if (!claim.current()) return;
      const refused = refusedAddress(error);
      if (refused) {
        setAddressError(refused);
        focusField(inputRef.current);
      } else setFormError(errorMessage(error, "Could not change the address. Try again."));
    } finally {
      claim.end();
    }
  };

  return (
    <Dialog
      open={workspace !== null}
      onOpenChange={(open) => {
        if (!open && !change.isPending) close();
      }}
    >
      {workspace && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change workspace address</DialogTitle>
            <DialogDescription className="break-words">
              Old links to /{workspace.slug} lead its members to the new address. No other workspace can take
              it.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
            <AddressField
              ref={inputRef}
              id="workspace-address"
              autoFocus
              value={address}
              onChange={(value) => {
                setAddress(value);
                setAddressError(null);
              }}
              error={addressError}
              disabled={change.isPending}
            />
            {formError && <FormAlert>{formError}</FormAlert>}
            <DialogFooter>
              <Button variant="ghost" disabled={change.isPending} onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={change.isPending}
                disabled={address === workspace.slug}
              >
                Change address
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
