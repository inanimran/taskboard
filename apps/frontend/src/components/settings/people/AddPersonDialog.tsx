import type { AdminUser, UserRole } from "@taskboard/client";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useCreateUser } from "../../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../../api/idempotency";
import { randomId } from "../../../api/ownEvents";
import { focusField } from "../../../lib/focusField";
import { useRequestGuard } from "../../../lib/requestGuard";
import { canPickAdminRole } from "../../../lib/settingsSections";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  useToast,
} from "../../../ui";
import { FormAlert } from "../../FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../formStyles";
import { PasswordInput } from "../PasswordInput";

type Field = "username" | "email" | "password";
type FieldErrors = Partial<Record<Field, string>>;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AddPersonDialog({
  open,
  onOpenChange,
  actorRole,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actorRole: UserRole | null;
  onAdded: (user: AdminUser) => void;
}) {
  const createUser = useCreateUser();
  const { toast } = useToast();
  const keyRef = useRef<{ signature: string; key: string } | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const guard = useRequestGuard();

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const canPick = canPickAdminRole(actorRole);

  useEffect(() => {
    if (!open) return;
    setUsername("");
    setEmail("");
    setPassword("");
    setRole("member");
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
    createUser.reset();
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
    setFormError(errorMessage(err, "Could not add the person."));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (createUser.isPending) return;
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
      role: canPick ? role : ("member" as const),
    };
    const claim = guard.begin();
    if (!claim) return;
    const signature = JSON.stringify(input);
    const key = keyRef.current?.signature === signature ? keyRef.current.key : randomId();
    keyRef.current = { signature, key };
    try {
      const result = await sendIdempotent(
        key,
        (nextKey) => {
          if (claim.current()) keyRef.current = { signature, key: nextKey };
        },
        (idempotencyKey) => createUser.mutateAsync({ ...input, idempotencyKey }),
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
      if (claim.current()) createUser.reset();
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && createUser.isPending) return;
        if (!next) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add person</DialogTitle>
          <DialogDescription>
            Share their password yourself — taskboard does not send email.
          </DialogDescription>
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
              disabled={createUser.isPending}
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
              disabled={createUser.isPending}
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
              disabled={createUser.isPending}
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
          {canPick ? (
            <div>
              <label htmlFor="add-person-role" className={FIELD_LABEL}>
                Role
              </label>
              <Select
                id="add-person-role"
                value={role}
                onValueChange={(next) => setRole(next as "member" | "admin")}
                options={[
                  { value: "member", label: "Member" },
                  { value: "admin", label: "Admin" },
                ]}
                disabled={createUser.isPending}
              />
            </div>
          ) : (
            <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
              Role: Member <span className="text-ink-muted">· Only the owner can add admins.</span>
            </p>
          )}
          {formError && <FormAlert>{formError}</FormAlert>}
          <DialogFooter>
            <Button variant="ghost" disabled={createUser.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={createUser.isPending}>
              Add person
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
