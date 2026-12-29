import type { SignedInUser } from "@taskboard/client";
import { type FormEvent, useRef, useState } from "react";
import { api, errorMessage, isApiError } from "../../api/client";
import { focusField } from "../../lib/focusField";
import { useCountdown } from "../../lib/useCountdown";
import { Button, Input } from "../../ui";
import { FormAlert } from "../FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../settings/formStyles";
import { isInvalidLinkError, retryAfterSecondsFrom } from "./linkLogic";

type Field = "username" | "email" | "password" | "repeat";
type FieldErrors = Partial<Record<Field, string>>;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LinkInviteForm({
  token,
  onInvalid,
  onSuccess,
}: {
  token: string;
  onInvalid: () => void;
  onSuccess: (user: SignedInUser) => void;
}) {
  const countdown = useCountdown();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const repeatRef = useRef<HTMLInputElement>(null);

  const locked = countdown.remaining > 0;
  const disabled = submitting || locked;
  const refs = { username: usernameRef, email: emailRef, password: passwordRef, repeat: repeatRef };
  const fail = (field: Field, message: string) => {
    setErrors((prev) => ({ ...prev, [field]: message }));
    focusField(refs[field].current);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    setErrors({});
    setFormError(null);
    const nextErrors: FieldErrors = {};
    if (!username.trim()) nextErrors.username = "Enter a username.";
    if (!email.trim()) nextErrors.email = "Enter an email address.";
    else if (!EMAIL.test(email.trim())) nextErrors.email = "Enter a valid email address.";
    if (password.length < 8) nextErrors.password = "Password must be at least 8 characters.";
    if (repeat !== password) nextErrors.repeat = "Passwords do not match.";
    const first = (["username", "email", "password", "repeat"] as Field[]).find((field) => nextErrors[field]);
    if (first) {
      setErrors(nextErrors);
      focusField(refs[first].current);
      return;
    }
    let timezone: string | undefined;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
    } catch {
      timezone = undefined;
    }
    setSubmitting(true);
    try {
      const res = await api.auth.acceptLink({
        token,
        username: username.trim(),
        email: email.trim(),
        password,
        ...(timezone ? { timezone } : {}),
      });
      onSuccess(res.user);
    } catch (err) {
      if (isApiError(err) && err.status === 429) {
        countdown.start(retryAfterSecondsFrom(err));
        setFormError(errorMessage(err, err.message));
      } else if (isInvalidLinkError(err)) {
        onInvalid();
      } else if (isApiError(err) && err.status === 409) {
        if (err.message.toLowerCase().includes("email")) fail("email", err.message);
        else fail("username", err.message);
      } else if (isApiError(err) && err.code === "invalid") {
        const message = err.message.toLowerCase();
        if (message.includes("username") || message.includes("letters a to z")) {
          fail("username", err.message);
        } else if (message.includes("email")) {
          fail("email", err.message);
        } else if (message.includes("password")) {
          fail(
            "password",
            message.includes("at least 8")
              ? "Password must be at least 8 characters."
              : "Choose another password.",
          );
        } else {
          setFormError(errorMessage(err, "Could not create the account. Try again."));
        }
      } else {
        setFormError(errorMessage(err, "Could not create the account. Try again."));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
        Create your account
      </h2>
      <div>
        <label htmlFor="link-username" className={FIELD_LABEL}>
          Username
        </label>
        <Input
          ref={usernameRef}
          id="link-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          invalid={Boolean(errors.username)}
          disabled={disabled}
        />
        {errors.username && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.username}
          </p>
        )}
      </div>
      <div>
        <label htmlFor="link-email" className={FIELD_LABEL}>
          Email
        </label>
        <Input
          ref={emailRef}
          id="link-email"
          name="email"
          type="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          invalid={Boolean(errors.email)}
          disabled={disabled}
        />
        {errors.email && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.email}
          </p>
        )}
      </div>
      <div>
        <label htmlFor="link-password" className={FIELD_LABEL}>
          Password
        </label>
        <Input
          ref={passwordRef}
          id="link-password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          invalid={Boolean(errors.password)}
          aria-describedby="link-password-hint"
          disabled={disabled}
        />
        <p id="link-password-hint" className={FIELD_HINT}>
          At least 8 characters
        </p>
        {errors.password && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.password}
          </p>
        )}
      </div>
      <div>
        <label htmlFor="link-repeat-password" className={FIELD_LABEL}>
          Repeat password
        </label>
        <Input
          ref={repeatRef}
          id="link-repeat-password"
          name="repeat-password"
          type="password"
          autoComplete="new-password"
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
          invalid={Boolean(errors.repeat)}
          disabled={disabled}
        />
        {errors.repeat && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.repeat}
          </p>
        )}
      </div>
      {formError && <FormAlert retryAfter={countdown.remaining}>{formError}</FormAlert>}
      <Button type="submit" variant="primary" loading={submitting} disabled={locked} className="w-full">
        {locked ? `Locked (${countdown.remaining}s)` : "Create account"}
      </Button>
    </form>
  );
}
