import { AlertCircle } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import { useSetupAccount } from "../api/hooks";
import { focusField } from "../lib/focusField";
import { Button, Input } from "../ui";

type FieldErrors = Partial<
  Record<"code" | "username" | "email" | "password" | "repeat" | "workspaceName", string>
>;

const FIELDS = ["code", "username", "email", "password", "repeat", "workspaceName"] as const;

const LABEL = "mb-1 block text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]";
const HINT = "mt-1 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]";
const FIELD_ERROR = "mt-1 text-xs text-danger pointer-coarse:text-[length:var(--tb-text-secondary)]";

export function CreateAccountForm({ onSetupDone }: { onSetupDone: (message: string) => void }) {
  const setup = useSetupAccount();

  const [code, setCode] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [workspaceName, setWorkspaceName] = useState("Workspace");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const repeatRef = useRef<HTMLInputElement>(null);
  const workspaceNameRef = useRef<HTMLInputElement>(null);
  const refs = {
    code: codeRef,
    username: usernameRef,
    email: emailRef,
    password: passwordRef,
    repeat: repeatRef,
    workspaceName: workspaceNameRef,
  };

  const fail = (field: keyof FieldErrors, message: string) => {
    setErrors({ [field]: message });
    focusField(refs[field].current);
  };

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = window.setInterval(() => {
      setRetryAfter((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAfter]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrors({});
    setFormError(null);

    const nextErrors: FieldErrors = {};
    if (!code.trim()) nextErrors.code = "Enter the setup code.";
    if (!username.trim()) nextErrors.username = "Enter a username.";
    if (!email.trim()) nextErrors.email = "Enter an email address.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
      nextErrors.email = "Enter a valid email address.";
    if (password.length < 8) nextErrors.password = "Password must be at least 8 characters.";
    if (repeat !== password) nextErrors.repeat = "Passwords do not match.";
    if (!workspaceName.trim()) nextErrors.workspaceName = "Enter a workspace name.";
    const first = FIELDS.find((field) => nextErrors[field]);
    if (first) {
      setErrors(nextErrors);
      focusField(refs[first].current);
      return;
    }

    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await setup.mutateAsync({
        code,
        username,
        email,
        password,
        workspaceName: workspaceName.trim(),
        ...(timezone ? { timezone } : {}),
      });
    } catch (err) {
      if (isApiError(err)) {
        if (err.code === "setup_done") {
          onSetupDone("The account already exists. Sign in.");
          return;
        }
        if (err.code === "invalid_setup_code") {
          fail("code", "That setup code is wrong.");
          return;
        }
        if (err.status === 429) {
          const details = err.details as { retryAfterSeconds?: unknown } | undefined;
          const seconds =
            typeof details?.retryAfterSeconds === "number" && details.retryAfterSeconds > 0
              ? Math.ceil(details.retryAfterSeconds)
              : 60;
          setRetryAfter(seconds);
          setFormError(errorMessage(err, err.message));
          return;
        }
        if (err.code === "invalid") {
          const message = err.message.toLowerCase();
          // About the workspace: "Enter a name", or how long one may be.
          if (/\bname\b/.test(message)) {
            fail("workspaceName", err.message);
            return;
          }
          if (message.includes("username") || message.includes("letters a to z")) {
            fail("username", err.message);
            return;
          }
          if (message.includes("email")) {
            fail("email", "Enter a valid email address.");
            return;
          }
          if (message.includes("password")) {
            fail(
              "password",
              message.includes("at least 8")
                ? "Password must be at least 8 characters."
                : "Choose another password.",
            );
            return;
          }
        }
      }
      setFormError(errorMessage(err, "Could not create the account. Try again."));
    }
  };

  const disabled = retryAfter > 0 || setup.isPending;

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div>
        <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
          Create your account
        </h2>
        <p className="mt-1 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
          This account becomes the owner.
        </p>
      </div>
      <div>
        <label htmlFor="setup-code" className={LABEL}>
          Setup code
        </label>
        <Input
          ref={codeRef}
          id="setup-code"
          name="setup-code"
          autoComplete="off"
          autoFocus
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          invalid={Boolean(errors.code)}
          aria-describedby="setup-code-hint"
          disabled={disabled}
        />
        <p id="setup-code-hint" className={HINT}>
          Find it in the server log.
        </p>
        {errors.code && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.code}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="setup-username" className={LABEL}>
          Username
        </label>
        <Input
          ref={usernameRef}
          id="setup-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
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
        <label htmlFor="setup-email" className={LABEL}>
          Email
        </label>
        <Input
          ref={emailRef}
          id="setup-email"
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
        <label htmlFor="setup-password" className={LABEL}>
          Password
        </label>
        <Input
          ref={passwordRef}
          id="setup-password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          invalid={Boolean(errors.password)}
          aria-describedby="setup-password-hint"
          disabled={disabled}
        />
        <p id="setup-password-hint" className={HINT}>
          At least 8 characters
        </p>
        {errors.password && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.password}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="setup-repeat-password" className={LABEL}>
          Repeat password
        </label>
        <Input
          ref={repeatRef}
          id="setup-repeat-password"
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

      <div>
        <label htmlFor="setup-workspace-name" className={LABEL}>
          Workspace name
        </label>
        <Input
          ref={workspaceNameRef}
          id="setup-workspace-name"
          name="workspace-name"
          autoComplete="off"
          maxLength={100}
          value={workspaceName}
          onChange={(e) => setWorkspaceName(e.target.value)}
          invalid={Boolean(errors.workspaceName)}
          aria-describedby="setup-workspace-name-hint"
          disabled={disabled}
        />
        <p id="setup-workspace-name-hint" className={HINT}>
          You can rename it any time.
        </p>
        {errors.workspaceName && (
          <p role="alert" className={FIELD_ERROR}>
            {errors.workspaceName}
          </p>
        )}
      </div>

      {formError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/35 bg-danger-soft px-3 py-2 text-sm text-danger"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p>{formError}</p>
            {retryAfter > 0 && (
              <p className="mt-0.5 text-xs tabular-nums">Retry available in {retryAfter}s.</p>
            )}
          </div>
        </div>
      )}

      <Button
        type="submit"
        variant="primary"
        loading={setup.isPending}
        disabled={retryAfter > 0}
        className="w-full"
      >
        {retryAfter > 0 ? `Locked (${retryAfter}s)` : "Create account"}
      </Button>
    </form>
  );
}
