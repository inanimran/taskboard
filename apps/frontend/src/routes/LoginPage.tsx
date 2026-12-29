import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMe, useSetupStatus } from "../api/hooks";
import { classifySession } from "../api/sessionState";
import { AuthFrame } from "../components/AuthFrame";
import { CreateAccountForm } from "../components/CreateAccountForm";
import { SignedOutTexts } from "../components/SignedOutTexts";
import { SignInForm } from "../components/SignInForm";
import { ServerAway } from "../components/states/ServerAway";
import { APP_NAME } from "../lib/appName";
import { safeNext } from "../lib/places";
import { sessionEnded, useRefusedActions, useSignedOut } from "../lib/signedOutTexts";
import { Spinner } from "../ui";

export function LoginPage() {
  const { data: me, error: meError } = useMe();
  const session = classifySession(me, meError);
  const navigate = useNavigate();
  const { next } = useSearch({ from: "/login" });

  const [forcedSignIn, setForcedSignIn] = useState(false);
  const noSession = session === "signed-out" || session === "unauthorized";
  const setupStatus = useSetupStatus(noSession && !forcedSignIn);
  const showSetup = noSession && !forcedSignIn && setupStatus.data?.needed === true;
  const setupPending = noSession && !forcedSignIn && setupStatus.data === undefined;
  const [notice, setNotice] = useState<string | null>(null);
  const ended = useSignedOut();
  const wasRefused = useRefusedActions();

  useEffect(() => {
    document.title = showSetup ? `Create your account · ${APP_NAME}` : `Sign in · ${APP_NAME}`;
  }, [showSetup]);

  useEffect(() => {
    // A signed-in person goes on to where they wanted, or to their workspace; so does one whose server is
    // away, where that is waited for.
    if (session === "authenticated" || session === "unreachable") {
      void navigate({ href: safeNext(next) ?? "/", replace: true });
    }
  }, [session, next, navigate]);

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
        <SignedOutTexts />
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

  const refused = wasRefused ? " Your last change was not made." : "";
  const endedNotice = ended?.elsewhere
    ? `You were signed out in another tab.${refused} ${
        ended.texts.length > 0
          ? "Unsaved text from this tab comes back when you sign in again."
          : "Sign in again to go on."
      }`
    : ended || sessionEnded()
      ? `You were signed out.${refused} Sign in again to go on.`
      : refused.trim() || null;

  return (
    <AuthFrame>
      <SignedOutTexts />
      {showSetup ? (
        <CreateAccountForm
          onSetupDone={(message) => {
            setForcedSignIn(true);
            setNotice(message);
          }}
        />
      ) : (
        <SignInForm
          submitLabel="Sign in"
          notice={notice ?? endedNotice}
          onSubmit={() => setNotice(null)}
          // The session above says where to go once it is there.
          onSignedIn={() => {}}
          footer={
            <p className="text-center text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              Forgot your password? Ask an admin for a reset link.
            </p>
          }
        />
      )}
    </AuthFrame>
  );
}
