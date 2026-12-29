import type { Account } from "@taskboard/client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useUpdateAccount } from "../../../api/hooks";
import { focusField } from "../../../lib/focusField";
import { useRequestGuard } from "../../../lib/requestGuard";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_LABEL } from "../formStyles";

export function EditPersonDialog({ user, onClose }: { user: Account | null; onClose: () => void }) {
  const updateUser = useUpdateAccount();
  const guard = useRequestGuard();
  const { toast } = useToast();
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<"username" | "email" | null>(null);
  const [fieldMessage, setFieldMessage] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setUsername(user.username);
    setEmail(user.email);
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
  }, [user]);

  const trimmedUsername = username.trim();
  const trimmedEmail = email.trim();
  const dirty = Boolean(user) && (trimmedUsername !== user?.username || trimmedEmail !== user?.email);
  const fail = (field: "username" | "email", message: string) => {
    setFieldError(field);
    setFieldMessage(message);
    focusField((field === "username" ? usernameRef : emailRef).current);
  };

  const close = () => {
    guard.cancel();
    updateUser.reset();
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !dirty || updateUser.isPending) return;
    setFieldError(null);
    setFieldMessage("");
    setFormError(null);
    if (!trimmedUsername) return fail("username", "Enter a username.");
    if (!trimmedEmail) return fail("email", "Enter an email address.");
    const claim = guard.begin();
    if (!claim) return;
    try {
      const updated = await updateUser.mutateAsync({
        id: user.id,
        patch: { username: trimmedUsername, email: trimmedEmail },
      });
      if (!claim.current()) return;
      toast({ title: `Updated ${updated.username}` });
      close();
    } catch (err) {
      if (!claim.current()) return;
      if (isApiError(err) && err.status === 409) {
        const message = err.message.toLowerCase();
        if (message.includes("email")) fail("email", err.message);
        else fail("username", err.message);
      } else if (isApiError(err) && err.code === "invalid") {
        const message = err.message.toLowerCase();
        if (message.includes("email")) fail("email", err.message);
        else fail("username", err.message);
      } else {
        setFormError(errorMessage(err, "Could not update the person. Try again."));
      }
    } finally {
      if (claim.current()) updateUser.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open && updateUser.isPending) return;
        if (!open) close();
      }}
    >
      {user && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">Edit {user.username}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
            <div>
              <label htmlFor="edit-person-username" className={FIELD_LABEL}>
                Username
              </label>
              <Input
                ref={usernameRef}
                id="edit-person-username"
                name="username"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                invalid={fieldError === "username"}
                disabled={updateUser.isPending}
              />
              {fieldError === "username" && (
                <p role="alert" className={FIELD_ERROR}>
                  {fieldMessage}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="edit-person-email" className={FIELD_LABEL}>
                Email
              </label>
              <Input
                ref={emailRef}
                id="edit-person-email"
                name="email"
                type="email"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                invalid={fieldError === "email"}
                disabled={updateUser.isPending}
              />
              {fieldError === "email" && (
                <p role="alert" className={FIELD_ERROR}>
                  {fieldMessage}
                </p>
              )}
            </div>
            {formError && <FormAlert>{formError}</FormAlert>}
            <DialogFooter>
              <Button variant="ghost" disabled={updateUser.isPending} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={updateUser.isPending} disabled={!dirty}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
