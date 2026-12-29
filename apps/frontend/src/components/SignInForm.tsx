import type { LoginResponse } from "@taskboard/client";
import { type FormEvent, type ReactNode, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import { useLogin } from "../api/hooks";
import { useCountdown } from "../lib/useCountdown";
import { Button, Input } from "../ui";
import { FormAlert } from "./FormAlert";
import { retryAfterSecondsFrom } from "./link/linkLogic";

const LABEL = "mb-1 block text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]";

/** Username or email and password. What was typed stays when the server says no. */
export function SignInForm({
  submitLabel,
  heading,
  notice,
  footer,
  username: initialUsername = "",
  busy = false,
  onSubmit,
  onSignedIn,
}: {
  submitLabel: string;
  heading?: ReactNode;
  notice?: string | null;
  footer: ReactNode;
  username?: string;
  /** What follows a sign-in is still going on. */
  busy?: boolean;
  onSubmit?: () => void;
  onSignedIn: (answer: LoginResponse) => void;
}) {
  const login = useLogin();
  const countdown = useCountdown();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const locked = countdown.remaining > 0;
  const disabled = locked || login.isPending || busy;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    setError(null);
    onSubmit?.();
    if (!username.trim() || !password) {
      setError("Enter your username or email and password.");
      return;
    }
    try {
      onSignedIn(await login.mutateAsync({ username: username.trim(), password }));
    } catch (err) {
      if (isApiError(err) && err.status === 429) countdown.start(retryAfterSecondsFrom(err));
      setError(errorMessage(err, "Unable to sign in. Check that the server is running."));
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {heading}
      <div>
        <label htmlFor="login-username" className={LABEL}>
          Username or email
        </label>
        <Input
          id="login-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={!initialUsername}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          invalid={Boolean(error)}
          disabled={disabled}
        />
      </div>
      <div>
        <label htmlFor="login-password" className={LABEL}>
          Password
        </label>
        <Input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          autoFocus={Boolean(initialUsername)}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          invalid={Boolean(error)}
          disabled={disabled}
        />
      </div>
      {notice && (
        <p
          role="status"
          className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]"
        >
          {notice}
        </p>
      )}
      {error && <FormAlert retryAfter={countdown.remaining}>{error}</FormAlert>}
      <Button
        type="submit"
        variant="primary"
        loading={login.isPending || busy}
        disabled={locked}
        className="w-full"
      >
        {locked ? `Locked (${countdown.remaining}s)` : submitLabel}
      </Button>
      {footer}
    </form>
  );
}
