import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useChangePassword } from "../../../api/hooks";
import { focusField } from "../../../lib/focusField";
import { useRequestGuard } from "../../../lib/requestGuard";
import { useCountdown } from "../../../lib/useCountdown";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { retryAfterSecondsFrom } from "../../link/linkLogic";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../formStyles";

type Field = "current" | "next" | "confirm";

export function ChangePasswordDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const changePassword = useChangePassword();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const countdown = useCountdown();
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldError, setFieldError] = useState<Field | null>(null);
  const [fieldMessage, setFieldMessage] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const close = () => {
    guard.cancel();
    changePassword.reset();
    setCurrent("");
    setNext("");
    setConfirm("");
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) return;
    setCurrent("");
    setNext("");
    setConfirm("");
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    countdown.reset();
  }, [open, countdown.reset]);

  const locked = countdown.remaining > 0;
  const busy = changePassword.isPending || locked;
  const refs = { current: currentRef, next: nextRef, confirm: confirmRef };

  const fail = (field: Field, message: string) => {
    setFieldError(field);
    setFieldMessage(message);
    focusField(refs[field].current);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    if (!current) return fail("current", "Enter your current password.");
    if (next.length < 8) return fail("next", "New password must be at least 8 characters.");
    if (next !== confirm) return fail("confirm", "New passwords do not match.");
    const claim = guard.begin();
    if (!claim) return;
    try {
      await changePassword.mutateAsync({ current, next });
      if (!claim.current()) return;
      toast({ title: "Password changed", variant: "success" });
      close();
    } catch (err) {
      if (!claim.current()) return;
      if (isApiError(err) && err.status === 429) {
        countdown.start(retryAfterSecondsFrom(err));
        setFormError(errorMessage(err, err.message));
      } else if (isApiError(err) && err.code === "invalid_credentials") {
        fail("current", "Current password is incorrect.");
      } else if (isApiError(err) && err.code === "invalid") {
        fail("next", err.message);
      } else {
        setFormError(errorMessage(err, "Could not change password. Try again."));
      }
    } finally {
      if (claim.current()) changePassword.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && changePassword.isPending) return;
        if (!nextOpen) close();
        else onOpenChange(true);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>Signs out other browsers; agent keys stay active.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
          <div>
            <label htmlFor="change-password-current" className={FIELD_LABEL}>
              Current password
            </label>
            <Input
              ref={currentRef}
              id="change-password-current"
              name="current-password"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              invalid={fieldError === "current"}
              disabled={busy}
            />
            {fieldError === "current" && (
              <p role="alert" className={FIELD_ERROR}>
                {fieldMessage}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="change-password-next" className={FIELD_LABEL}>
              New password
            </label>
            <Input
              ref={nextRef}
              id="change-password-next"
              name="new-password"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              invalid={fieldError === "next"}
              aria-describedby="change-password-next-hint"
              disabled={busy}
            />
            <p id="change-password-next-hint" className={FIELD_HINT}>
              At least 8 characters
            </p>
            {fieldError === "next" && (
              <p role="alert" className={FIELD_ERROR}>
                {fieldMessage}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="change-password-confirm" className={FIELD_LABEL}>
              Confirm new password
            </label>
            <Input
              ref={confirmRef}
              id="change-password-confirm"
              name="confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              invalid={fieldError === "confirm"}
              disabled={busy}
            />
            {fieldError === "confirm" && (
              <p role="alert" className={FIELD_ERROR}>
                {fieldMessage}
              </p>
            )}
          </div>
          {formError && <FormAlert retryAfter={countdown.remaining}>{formError}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" disabled={changePassword.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={changePassword.isPending} disabled={locked}>
              {locked ? `Locked (${countdown.remaining}s)` : "Change password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
