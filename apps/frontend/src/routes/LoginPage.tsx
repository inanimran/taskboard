import { useNavigate } from "@tanstack/react-router";
import { AlertCircle } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import { useLogin, useMe, useSetupStatus } from "../api/hooks";
import { classifySession } from "../api/sessionState";
import { AuthFrame } from "../components/AuthFrame";
import { CreateAccountForm } from "../components/CreateAccountForm";
import { ServerAway } from "../components/states/ServerAway";
import { APP_NAME } from "../lib/appName";
import { Button, Input, Spinner } from "../ui";

export function LoginPage() {
  const { data: me, error: meError } = useMe();
  const session = classifySession(me, meError);
  const login = useLogin();
  const navigate = useNavigate();

  const [forcedSignIn, setForcedSignIn] = useState(false);
  const noSession = session === "signed-out" || session === "unauthorized";
  const setupStatus = useSetupStatus(noSession && !forcedSignIn);
  const showSetup = noSession && !forcedSignIn && setupStatus.data?.needed === true;
  const setupPending = noSession && !forcedSignIn && setupStatus.data === undefined;

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number>(0);

  useEffect(() => {
    document.title = showSetup ? `Create your account · ${APP_NAME}` : `Sign in · ${APP_NAME}`;
  }, [showSetup]);

  useEffect(() => {
    // A reachable session goes home; an unreachable server shows the app frame's retry state.
    if (session === "authenticated" || session === "unreachable") {
      void navigate({ to: "/", replace: true });
    }
  }, [session, navigate]);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = window.setInterval(() => {
      setRetryAfter((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAfter]);

  if (session === "checking" || session === "authenticated" || session === "unreachable") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg">
        <Spinner size="lg" label="Checking session" />
      </div>
    );
  }

  if (setupPending && setupStatus.isError) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
        <ServerAway onRetry={() => void setupStatus.refetch()} retrying={setupStatus.isFetching} />
      </div>
    );
  }

  if (setupPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg">
        <Spinner size="lg" label="Checking account setup" />
      </div>
    );
  }

  if (showSetup) {
    return (
      <AuthFrame>
        <CreateAccountForm
          onSetupDone={(message) => {
            setForcedSignIn(true);
            setNotice(message);
            document.title = `Sign in · ${APP_NAME}`;
          }}
        />
      </AuthFrame>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (!username.trim() || !password) {
      setError("Enter your username or email and password.");
      return;
    }

    try {
      await login.mutateAsync({ username: username.trim(), password });
      void navigate({ to: "/", replace: true });
    } catch (err) {
      if (isApiError(err)) {
        if (err.status === 429) {
          const details = err.details as { retryAfterSeconds?: unknown } | undefined;
          const seconds =
            typeof details?.retryAfterSeconds === "number" && details.retryAfterSeconds > 0
              ? Math.ceil(details.retryAfterSeconds)
              : 60;
          setRetryAfter(seconds);
          setError(errorMessage(err, err.message));
        } else {
          setError(errorMessage(err, err.message));
        }
      } else {
        setError(errorMessage(err, "Unable to sign in. Check that the server is running."));
      }
    }
  };

  return (
    <AuthFrame>
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div>
          <label
            htmlFor="login-username"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
          >
            Username or email
          </label>
          <Input
            id="login-username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            invalid={Boolean(error)}
            disabled={retryAfter > 0 || login.isPending}
          />
        </div>

        <div>
          <label
            htmlFor="login-password"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
          >
            Password
          </label>
          <Input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            invalid={Boolean(error)}
            disabled={retryAfter > 0 || login.isPending}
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

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/35 bg-danger-soft px-3 py-2 text-sm text-danger"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p>{error}</p>
              {retryAfter > 0 && (
                <p className="mt-0.5 text-xs tabular-nums">Retry available in {retryAfter}s.</p>
              )}
            </div>
          </div>
        )}

        <Button
          type="submit"
          variant="primary"
          loading={login.isPending}
          disabled={retryAfter > 0}
          className="w-full"
        >
          {retryAfter > 0 ? `Locked (${retryAfter}s)` : "Sign in"}
        </Button>
        <p className="text-center text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          Forgot your password? Ask an admin for a reset link.
        </p>
      </form>
    </AuthFrame>
  );
}
