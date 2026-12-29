import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useChangeUsername } from "../../../api/hooks";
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

export function ChangeUsernameDialog({
  open,
  onOpenChange,
  currentUsername,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentUsername: string;
}) {
  const changeUsername = useChangeUsername();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const countdown = useCountdown();
  const usernameRef = useRef<HTMLInputElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);

  const [username, setUsername] = useState("");
  const [current, setCurrent] = useState("");
  const [fieldError, setFieldError] = useState<"username" | "current" | null>(null);
  const [fieldMessage, setFieldMessage] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const close = () => {
    guard.cancel();
    changeUsername.reset();
    setCurrent("");
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) return;
    setUsername(currentUsername);
    setCurrent("");
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    countdown.reset();
  }, [open, currentUsername, countdown.reset]);

  const locked = countdown.remaining > 0;
  const busy = changeUsername.isPending || locked;

  const fail = (field: "username" | "current", message: string) => {
    setFieldError(field);
    setFieldMessage(message);
    focusField((field === "username" ? usernameRef : currentRef).current);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    if (!username.trim()) return fail("username", "Enter a username.");
    if (!current) return fail("current", "Enter your current password.");
    const claim = guard.begin();
    if (!claim) return;
    try {
      await changeUsername.mutateAsync({ current, username: username.trim() });
      if (!claim.current()) return;
      toast({ title: "Username changed", variant: "success" });
      close();
    } catch (err) {
      if (!claim.current()) return;
      if (isApiError(err) && err.status === 429) {
        countdown.start(retryAfterSecondsFrom(err));
        setFormError(errorMessage(err, err.message));
      } else if (isApiError(err) && err.code === "invalid_credentials") {
        fail("current", "Current password is incorrect.");
      } else if (isApiError(err) && err.status === 409) {
        fail("username", err.message);
      } else if (isApiError(err) && err.code === "invalid") {
        fail("username", err.message);
      } else {
        setFormError(errorMessage(err, "Could not change username. Try again."));
      }
    } finally {
      if (claim.current()) changeUsername.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && changeUsername.isPending) return;
        if (!next) close();
        else onOpenChange(true);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change username</DialogTitle>
          <DialogDescription>You sign in with your username or email.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
          <div>
            <label htmlFor="change-username" className={FIELD_LABEL}>
              Username
            </label>
            <Input
              ref={usernameRef}
              id="change-username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              invalid={fieldError === "username"}
              disabled={busy}
            />
            {fieldError === "username" && (
              <p role="alert" className={FIELD_ERROR}>
                {fieldMessage}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="change-username-current" className={FIELD_LABEL}>
              Current password
            </label>
            <Input
              ref={currentRef}
              id="change-username-current"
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
            <Button variant="ghost" disabled={changeUsername.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={changeUsername.isPending} disabled={locked}>
              {locked ? `Locked (${countdown.remaining}s)` : "Save username"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
