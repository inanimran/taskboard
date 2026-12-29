import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../../api/idempotency";
import { randomId } from "../../../api/ownEvents";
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
  Input,
  useToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../formStyles";
import { PasswordInput } from "../PasswordInput";

type Field = "username" | "email" | "password";
type FieldErrors = Partial<Record<Field, string>>;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type NewAccount = { username: string; email: string; password: string };

/** Types in an account for somebody else: their details, and below them what the page adds about roles. */
export function AddPersonDialog<Created extends { username: string }>({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  children,
  choices,
  create,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  submitLabel: string;
  /** The fields for roles; told whether the form is being sent. */
  children: (busy: boolean) => ReactNode;
  /** What those fields say, so a changed choice counts as another request. */
  choices: string;
  create: (input: NewAccount, idempotencyKey: string) => Promise<Created>;
  onAdded: (created: Created) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();
  const keyRef = useRef<{ signature: string; key: string } | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const guard = useRequestGuard();

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUsername("");
    setEmail("");
    setPassword("");
    setErrors({});
    setFormError(null);
    keyRef.current = null;
  }, [open]);

  const refs = { username: usernameRef, email: emailRef, password: passwordRef };
  const fail = (field: Field, message: string) => {
    setErrors((prev) => ({ ...prev, [field]: message }));
    focusField(refs[field].current);
  };

  const close = () => {
    guard.cancel();
    setBusy(false);
    setPassword("");
    setErrors({});
    setFormError(null);
    keyRef.current = null;
    onOpenChange(false);
  };

  const handleError = (err: unknown, gone: boolean) => {
    if (gone) {
      setFormError(IDEMPOTENCY_GONE_MESSAGE);
      return;
    }
    if (isApiError(err) && (err.status === 409 || err.code === "invalid")) {
      const message = err.message.toLowerCase();
      if (message.includes("username") || message.includes("letters a to z")) {
        fail("username", err.message);
        return;
      }
      if (message.includes("email")) {
        fail("email", err.message);
        return;
      }
      if (message.includes("password")) {
        fail("password", err.message);
        return;
      }
    }
    setFormError(errorMessage(err, "Could not add the account."));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrors({});
    setFormError(null);
    if (!username.trim()) return fail("username", "Enter a username.");
    if (!email.trim()) return fail("email", "Enter an email address.");
    if (!EMAIL.test(email.trim())) return fail("email", "Enter a valid email address.");
    if (password.length < 8) return fail("password", "Password must be at least 8 characters.");

    const input = {
      username: username.trim(),
      email: email.trim(),
      password,
    };
    const claim = guard.begin();
    if (!claim) return;
    setBusy(true);
    const signature = JSON.stringify([input, choices]);
    const key = keyRef.current?.signature === signature ? keyRef.current.key : randomId();
    keyRef.current = { signature, key };
    try {
      const result = await sendIdempotent(
        key,
        (nextKey) => {
          if (claim.current()) keyRef.current = { signature, key: nextKey };
        },
        (idempotencyKey) => create(input, idempotencyKey),
      );
      if (!claim.current()) return;
      if (!result.ok) {
        handleError(result.error, result.gone);
        return;
      }
      keyRef.current = null;
      const created = result.value;
      toast({ title: `Added ${created.username}` });
      close();
      onAdded(created);
    } catch (err) {
      if (claim.current()) handleError(err, false);
    } finally {
      if (claim.current()) setBusy(false);
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        if (!next) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
          <div>
            <label htmlFor="add-person-username" className={FIELD_LABEL}>
              Username
            </label>
            <Input
              ref={usernameRef}
              id="add-person-username"
              name="username"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              invalid={Boolean(errors.username)}
              disabled={busy}
            />
            {errors.username && (
              <p role="alert" className={FIELD_ERROR}>
                {errors.username}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="add-person-email" className={FIELD_LABEL}>
              Email
            </label>
            <Input
              ref={emailRef}
              id="add-person-email"
              name="email"
              type="email"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              invalid={Boolean(errors.email)}
              disabled={busy}
            />
            {errors.email && (
              <p role="alert" className={FIELD_ERROR}>
                {errors.email}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="add-person-password" className={FIELD_LABEL}>
              Password
            </label>
            <PasswordInput
              ref={passwordRef}
              id="add-person-password"
              name="new-password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              invalid={Boolean(errors.password)}
              aria-describedby="add-person-password-hint"
              disabled={busy}
            />
            <p id="add-person-password-hint" className={FIELD_HINT}>
              At least 8 characters
            </p>
            {errors.password && (
              <p role="alert" className={FIELD_ERROR}>
                {errors.password}
              </p>
            )}
          </div>
          {children(busy)}
          {formError && <FormAlert>{formError}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
