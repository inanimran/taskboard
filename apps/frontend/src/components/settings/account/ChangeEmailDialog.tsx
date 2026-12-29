import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useChangeEmail } from "../../../api/hooks";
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
import { DIALOG_FORM, FIELD_ERROR, FIELD_LABEL } from "../formStyles";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ChangeEmailDialog({
  open,
  onOpenChange,
  currentEmail,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentEmail: string;
}) {
  const changeEmail = useChangeEmail();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const countdown = useCountdown();
  const emailRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);

  const [email, setEmail] = useState("");
  const [current, setCurrent] = useState("");
  const [fieldError, setFieldError] = useState<"email" | "current" | null>(null);
  const [fieldMessage, setFieldMessage] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const close = () => {
    guard.cancel();
    changeEmail.reset();
    setCurrent("");
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) return;
    setEmail(currentEmail);
    setCurrent("");
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    countdown.reset();
  }, [open, currentEmail, countdown.reset]);

  const locked = countdown.remaining > 0;
  const busy = changeEmail.isPending || locked;

  const fail = (field: "email" | "current", message: string) => {
    setFieldError(field);
    setFieldMessage(message);
    focusField((field === "email" ? emailRef : currentRef).current);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    if (!email.trim()) return fail("email", "Enter an email address.");
    if (!EMAIL.test(email.trim())) return fail("email", "Enter a valid email address.");
    if (!current) return fail("current", "Enter your current password.");
    const claim = guard.begin();
    if (!claim) return;
    try {
      await changeEmail.mutateAsync({ current, email: email.trim() });
      if (!claim.current()) return;
      toast({ title: "Email changed", variant: "success" });
      close();
    } catch (err) {
      if (!claim.current()) return;
      if (isApiError(err) && err.status === 429) {
        countdown.start(retryAfterSecondsFrom(err));
        setFormError(errorMessage(err, err.message));
      } else if (isApiError(err) && err.code === "invalid_credentials") {
        fail("current", "Current password is incorrect.");
      } else if (isApiError(err) && err.status === 409) {
        fail("email", err.message);
      } else if (isApiError(err) && err.code === "invalid") {
        fail("email", err.message);
      } else {
        setFormError(errorMessage(err, "Could not change email. Try again."));
      }
    } finally {
      if (claim.current()) changeEmail.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && changeEmail.isPending) return;
        if (!next) close();
        else onOpenChange(true);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change email</DialogTitle>
          <DialogDescription>You can sign in with your username or email.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
          <div>
            <label htmlFor="change-email" className={FIELD_LABEL}>
              Email
            </label>
            <Input
              ref={emailRef}
              id="change-email"
              name="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              invalid={fieldError === "email"}
              disabled={busy}
            />
            {fieldError === "email" && (
              <p role="alert" className={FIELD_ERROR}>
                {fieldMessage}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="change-email-current" className={FIELD_LABEL}>
              Current password
            </label>
            <Input
              ref={currentRef}
              id="change-email-current"
              name="current-password"
              type="password"
              autoComplete="current-password"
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
          {formError && <FormAlert retryAfter={countdown.remaining}>{formError}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" disabled={changeEmail.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={changeEmail.isPending} disabled={locked}>
              {locked ? `Locked (${countdown.remaining}s)` : "Save email"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
