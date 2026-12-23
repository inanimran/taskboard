import { useNavigate } from "@tanstack/react-router";
import { AlertCircle, Monitor, Moon, Sun } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import { useLogin, useMe } from "../api/hooks";
import { classifySession } from "../api/sessionState";
import { DayRing } from "../components/DayRing";
import { APP_NAME } from "../lib/appName";
import { useTheme } from "../lib/theme";
import { Button, Input, Spinner } from "../ui";

const THEME_LABELS = {
  system: "System",
  light: "Light",
  dark: "Dark",
} as const;

export function LoginPage() {
  const { data: me, error: meError } = useMe();
  const session = classifySession(me, meError);
  const login = useLogin();
  const navigate = useNavigate();
  const { mode, cycleMode } = useTheme();

  useEffect(() => {
    document.title = `Sign in · ${APP_NAME}`;
  }, []);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState<number>(0);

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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!username.trim() || !password) {
      setError("Enter both your username and password.");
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
    <div className="flex min-h-dvh flex-col bg-bg text-ink">
      <div className="flex justify-end p-4 pointer-coarse:pt-[max(16px,env(safe-area-inset-top))] pointer-coarse:pr-[max(16px,env(safe-area-inset-right))]">
        <Button size="sm" variant="ghost" onClick={cycleMode} aria-label={`Theme: ${THEME_LABELS[mode]}`}>
          {mode === "dark" ? (
            <Moon className="h-3.5 w-3.5" aria-hidden="true" />
          ) : mode === "light" ? (
            <Sun className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{THEME_LABELS[mode]}</span>
        </Button>
      </div>

      <main className="flex flex-1 items-center justify-center px-4 pb-12 pointer-coarse:pb-[max(48px,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-72 pointer-coarse:max-w-80">
          <div className="mb-6 flex items-center gap-3">
            <DayRing size={32} />
            <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)]">
              {APP_NAME}
            </h1>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="login-username"
                className="mb-1 block text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
              >
                Username
              </label>
              <Input
                id="login-username"
                name="username"
                autoComplete="username"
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
          </form>
        </div>
      </main>
    </div>
  );
}
