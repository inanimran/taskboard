import type { Account } from "@taskboard/client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useSetAccountPassword } from "../../../api/hooks";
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
  useToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../formStyles";
import { PasswordInput } from "../PasswordInput";

export function SetPasswordDialog({ user, onClose }: { user: Account | null; onClose: () => void }) {
  const setPasswordMutation = useSetAccountPassword();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const passwordRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setPassword("");
    setFieldError(null);
    setFormError(null);
  }, [user]);

  const close = () => {
    guard.cancel();
    setPasswordMutation.reset();
    setPassword("");
    setFieldError(null);
    setFormError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || setPasswordMutation.isPending) return;
    setFieldError(null);
    setFormError(null);
    if (password.length < 8) {
      setFieldError("Password must be at least 8 characters.");
      focusField(passwordRef.current);
      return;
    }
    const claim = guard.begin();
    if (!claim) return;
    try {
      await setPasswordMutation.mutateAsync({ id: user.id, password });
      if (!claim.current()) return;
      toast({ title: `Password updated for ${user.username}` });
      close();
    } catch (err) {
      if (!claim.current()) return;
      if (isApiError(err) && err.code === "invalid") {
        setFieldError(err.message);
        focusField(passwordRef.current);
      } else {
        setFormError(errorMessage(err, "Could not set the password."));
      }
    } finally {
      if (claim.current()) setPasswordMutation.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open && setPasswordMutation.isPending) return;
        if (!open) close();
      }}
    >
      {user && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">Set password for {user.username}</DialogTitle>
            <DialogDescription>
              Signs {user.username} out of all browsers. Their agent keys stay active.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
            <div>
              <label htmlFor="set-person-password" className={FIELD_LABEL}>
                New password
              </label>
              <PasswordInput
                ref={passwordRef}
                id="set-person-password"
                name="new-password"
                autoComplete="new-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                invalid={Boolean(fieldError)}
                aria-describedby="set-person-password-hint"
                disabled={setPasswordMutation.isPending}
              />
              <p id="set-person-password-hint" className={FIELD_HINT}>
                At least 8 characters. Share it with them — no email is sent.
              </p>
              {fieldError && (
                <p role="alert" className={FIELD_ERROR}>
                  {fieldError}
                </p>
              )}
            </div>
            {formError && <FormAlert>{formError}</FormAlert>}
            <DialogFooter>
              <Button variant="ghost" disabled={setPasswordMutation.isPending} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={setPasswordMutation.isPending}>
                Set password
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
