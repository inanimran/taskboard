import type { LoginResponse } from "@taskboard/client";
import { type FormEvent, useRef, useState } from "react";
import { api, errorMessage, isApiError } from "../../api/client";
import { focusField } from "../../lib/focusField";
import { useCountdown } from "../../lib/useCountdown";
import { Button, Input } from "../../ui";
import { FormAlert } from "../FormAlert";
import { DIALOG_FORM, FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../settings/formStyles";
import { isInvalidLinkError, retryAfterSecondsFrom } from "./linkLogic";

type Field = "password" | "repeat";

export function LinkResetForm({
  token,
  username,
  onInvalid,
  onSuccess,
}: {
  token: string;
  username: string;
  onInvalid: () => void;
  onSuccess: (answer: LoginResponse) => void;
}) {
  const countdown = useCountdown();
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const repeatRef = useRef<HTMLInputElement>(null);

  const locked = countdown.remaining > 0;
  const disabled = submitting || locked;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    setErrors({});
    setFormError(null);
    if (password.length < 8) {
      setErrors({ password: "Password must be at least 8 characters." });
      focusField(passwordRef.current);
      return;
    }
    if (repeat !== password) {
      setErrors({ repeat: "Passwords do not match." });
      focusField(repeatRef.current);
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.auth.acceptLink({ token, password });
      onSuccess(res);
    } catch (err) {
      if (isApiError(err) && err.status === 429) {
        // Without the server's "in N seconds", which would stand still next to the countdown.
        countdown.start(retryAfterSecondsFrom(err));
        setFormError("Too many failed attempts.");
      } else if (isInvalidLinkError(err)) {
        onInvalid();
      } else if (isApiError(err) && err.code === "invalid") {
        const message = err.message.toLowerCase();
        if (message.includes("password")) {
          setErrors({
            password: message.includes("at least 8")
              ? "Password must be at least 8 characters."
              : "Choose another password.",
          });
          focusField(passwordRef.current);
        } else {
          setFormError(errorMessage(err, "Could not set the password. Try again."));
        }
      } else {
        setFormError(errorMessage(err, "Could not set the password. Try again."));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className={DIALOG_FORM} noValidate>
      <div>
        <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
          Reset password
        </h2>
        <p className="mt-1 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
          Choose a new password for <strong className="font-medium text-ink">{username}</strong>.
        </p>
      </div>
      <div>
        <label htmlFor="link-new-password" className={FIELD_LABEL}>
          New password
        </label>
        <Input
          ref={passwordRef}
          id="link-new-password"
          name="new-password"
          type="password"
          autoComplete="new-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          invalid={Boolean(errors.password)}
          aria-describedby="link-new-password-hint"
          disabled={disabled}
        />
        <p id="link-new-password-hint" className={FIELD_HINT}>
          At least 8 characters
        </p>
        {errors.password && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.password}
          </p>
        )}
      </div>
      <div>
        <label htmlFor="link-repeat-new-password" className={FIELD_LABEL}>
          Repeat new password
        </label>
        <Input
          ref={repeatRef}
          id="link-repeat-new-password"
          name="repeat-new-password"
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
      <p className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
        Other browsers will be signed out. Agent keys stay active.
      </p>
      {formError && <FormAlert retryAfter={countdown.remaining}>{formError}</FormAlert>}
      <Button type="submit" variant="primary" loading={submitting} disabled={locked} className="w-full">
        {locked ? `Locked (${countdown.remaining}s)` : "Set new password"}
      </Button>
    </form>
  );
}
