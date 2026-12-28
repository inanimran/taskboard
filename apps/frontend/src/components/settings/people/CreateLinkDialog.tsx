import type { UserRole } from "@taskboard/client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { useCreateUserLink } from "../../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../../api/idempotency";
import { randomId } from "../../../api/ownEvents";
import { canPickAdminRole } from "../../../lib/settingsSections";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Select,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { linkAddress } from "../../link/linkLogic";
import { DIALOG_FORM, FIELD_LABEL } from "../formStyles";

export function CreateLinkDialog({
  open,
  onOpenChange,
  actorRole,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actorRole: UserRole | null;
  onCreated: (ready: { kind: "invite"; role: "member" | "admin"; url: string }) => void;
}) {
  const createLink = useCreateUserLink();
  const keyRef = useRef<{ signature: string; key: string } | null>(null);
  const suppressReturnFocus = useRef(false);
  const [role, setRole] = useState<"member" | "admin">("member");
  const [error, setError] = useState<string | null>(null);
  const canPick = canPickAdminRole(actorRole);
  const effectiveRole = canPick ? role : "member";

  useEffect(() => {
    if (!open) return;
    setRole("member");
    setError(null);
    keyRef.current = null;
    suppressReturnFocus.current = false;
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (createLink.isPending) return;
    setError(null);
    const input = { kind: "invite" as const, role: effectiveRole };
    const signature = JSON.stringify(input);
    const key = keyRef.current?.signature === signature ? keyRef.current.key : randomId();
    keyRef.current = { signature, key };
    try {
      const result = await sendIdempotent(
        key,
        (nextKey) => {
          keyRef.current = { signature, key: nextKey };
        },
        (idempotencyKey) => createLink.mutateAsync({ ...input, idempotencyKey }),
      );
      if (!result.ok) {
        setError(
          result.gone ? IDEMPOTENCY_GONE_MESSAGE : errorMessage(result.error, "Could not create the link."),
        );
        return;
      }
      keyRef.current = null;
      const created = result.value;
      const url = linkAddress(window.location.origin, created.path);
      suppressReturnFocus.current = true;
      onCreated({ kind: "invite", role: effectiveRole, url });
    } catch (err) {
      setError(errorMessage(err, "Could not create the link."));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && createLink.isPending) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (suppressReturnFocus.current) {
            suppressReturnFocus.current = false;
            event.preventDefault();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>Create invite link</DialogTitle>
          <DialogDescription>
            Works once and expires in 7 days. Send it to the person yourself — taskboard does not send email.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
          <div>
            <label htmlFor="create-link-role" className={FIELD_LABEL}>
              Role
            </label>
            {canPick ? (
              <Select
                id="create-link-role"
                value={role}
                onValueChange={(next) => setRole(next as "member" | "admin")}
                options={[
                  { value: "member", label: "Member" },
                  { value: "admin", label: "Admin" },
                ]}
                disabled={createLink.isPending}
              />
            ) : (
              <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
                Role: Member <span className="text-ink-muted">· Only the owner can add admins.</span>
              </p>
            )}
          </div>
          {error && <FormAlert>{error}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" disabled={createLink.isPending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={createLink.isPending}>
              Create link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
