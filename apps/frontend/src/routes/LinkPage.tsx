import { useNavigate } from "@tanstack/react-router";
import type { InspectedLink, LoginResponse } from "@taskboard/client";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage, isApiError, queryClient } from "../api/client";
import { signInLocally, useLogout, useMe } from "../api/hooks";
import { meQuery } from "../api/queries";
import { AuthFrame } from "../components/AuthFrame";
import { LinkInviteForm } from "../components/link/LinkInviteForm";
import { LinkResetForm } from "../components/link/LinkResetForm";
import {
  LinkArchivedView,
  LinkInvalidView,
  LinkJoinView,
  LinkMemberView,
  LinkSignOutView,
  LinkSwitch,
  LinkThrottledView,
} from "../components/link/LinkStatusViews";
import {
  classifyLinkError,
  initialLinkRequest,
  isInvalidLinkError,
  type LinkChoice,
  type LinkRequest,
  linkAnswerIsCurrent,
  linkView,
  nextLinkRequest,
  retryAfterSecondsFrom,
  tokenFromHash,
} from "../components/link/linkLogic";
import { SignInForm } from "../components/SignInForm";
import { ServerAway } from "../components/states/ServerAway";
import { APP_NAME } from "../lib/appName";
import { hasUnsavedText } from "../lib/unsavedTexts";
import { useCountdown } from "../lib/useCountdown";
import { Spinner, useToast } from "../ui";

type Phase =
  | { kind: "checking" }
  | { kind: "away" }
  | { kind: "throttled"; retryAfter: number; nonce: number }
  /** What the server said about the link; null when it does not work. */
  | { kind: "known"; link: InspectedLink | null };

let capturedToken: string | undefined;

function stripLinkHash(): void {
  if (typeof window !== "undefined" && window.location.hash) {
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`,
    );
  }
}

/** Reads the token once and takes it out of the address bar; it is kept only in memory. */
function takeLinkToken(): string {
  if (capturedToken !== undefined) return capturedToken;
  const token = tokenFromHash(typeof window === "undefined" ? "" : window.location.hash);
  capturedToken = token;
  stripLinkHash();
  return token;
}

function forgetLinkToken(): void {
  capturedToken = undefined;
}

export function LinkPage() {
  const [request, setRequest] = useState<LinkRequest>(() => initialLinkRequest(takeLinkToken()));
  const token = request.token;
  const currentRequestRef = useRef(request);
  currentRequestRef.current = request;
  const [phase, setPhase] = useState<Phase>(() =>
    token ? { kind: "checking" } : { kind: "known", link: null },
  );
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const silentRef = useRef(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<LinkChoice>(null);
  const [joining, setJoining] = useState(false);
  /** On the way into the app; the page must not say meanwhile that they are in the workspace already. */
  const [entering, setEntering] = useState(false);
  /** A name typed for a new account that is in use, to sign in with. */
  const [knownName, setKnownName] = useState("");
  const countdown = useCountdown();
  const logout = useLogout();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { data: me = null } = useMe();

  useEffect(() => {
    document.title = APP_NAME;
  }, []);

  useEffect(
    () => () => {
      forgetLinkToken();
    },
    [],
  );

  useEffect(() => {
    const onHashChange = () => {
      const next = nextLinkRequest(currentRequestRef.current, window.location.hash);
      stripLinkHash();
      if (!next) return;
      currentRequestRef.current = next;
      capturedToken = next.token;
      silentRef.current = false;
      setRetrying(false);
      setSigningOut(false);
      setError(null);
      setChoice(null);
      setAttempt(0);
      setPhase({ kind: "checking" });
      setRequest(next);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!token) return;
    const generation = request.generation;
    const requestToken = token;
    let cancelled = false;
    const silent = silentRef.current;
    silentRef.current = false;
    if (!silent) setPhase({ kind: "checking" });
    void (async () => {
      const [meRes, linkRes] = await Promise.allSettled([
        // Asked as the page loaded, a moment ago; only a second look at the link asks again. Without a
        // session the answer is a 401, or null once that is known.
        queryClient.fetchQuery({ ...meQuery, ...(attempt > 0 ? { staleTime: 0 } : {}) }),
        api.auth.inspectLink(token),
      ]);
      if (
        cancelled ||
        !linkAnswerIsCurrent(generation, currentRequestRef.current.generation) ||
        currentRequestRef.current.token !== requestToken
      ) {
        return;
      }
      setRetrying(false);
      const isSignedOut =
        meRes.status === "rejected" && isApiError(meRes.reason) && meRes.reason.status === 401;
      if (linkRes.status === "rejected") {
        const info = classifyLinkError(linkRes.reason);
        if (info.kind === "throttled") {
          setPhase({ kind: "throttled", retryAfter: info.retryAfterSeconds ?? 60, nonce: attempt });
        } else {
          setPhase(info.kind === "invalid" ? { kind: "known", link: null } : { kind: "away" });
        }
        return;
      }
      if (meRes.status === "rejected" && !isSignedOut) {
        setPhase({ kind: "away" });
        return;
      }
      setPhase({ kind: "known", link: linkRes.value });
    })();
    return () => {
      cancelled = true;
    };
  }, [request, token, attempt]);

  useEffect(() => {
    if (phase.kind !== "away") return;
    const timer = window.setTimeout(() => {
      silentRef.current = true;
      setAttempt((value) => value + 1);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const retry = () => {
    silentRef.current = true;
    setRetrying(true);
    setAttempt((value) => value + 1);
  };

  /** Looks at the link again, when it turned out not to be what this page thinks. */
  const checkAgain = () => {
    setChoice(null);
    setAttempt((value) => value + 1);
  };

  const enter = (slug: string | null) => {
    setEntering(true);
    forgetLinkToken();
    if (slug) {
      void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: slug }, search: {}, replace: true });
    } else void navigate({ to: "/", replace: true });
  };

  /** The workspace the link leads to, once an answer says that the person is in it. */
  const slugOf = (answer: LoginResponse, link: InspectedLink) =>
    link.kind === "invite"
      ? (answer.workspaces.find((workspace) => workspace.id === link.workspaceId)?.slug ?? null)
      : null;

  const join = async (link: InspectedLink) => {
    if (joining) return;
    setJoining(true);
    setError(null);
    try {
      const answer = await api.auth.joinWithLink(token);
      setEntering(true);
      signInLocally(answer);
      enter(slugOf(answer, link));
    } catch (err) {
      // It was used, revoked, or its workspace archived, or the person is in it already.
      if (isInvalidLinkError(err) || (isApiError(err) && [401, 409].includes(err.status)))
        return checkAgain();
      if (isApiError(err) && err.status === 429) countdown.start(retryAfterSecondsFrom(err));
      setError(errorMessage(err, "Could not join the workspace. Try again."));
    } finally {
      setJoining(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setError(null);
    try {
      await logout.mutateAsync();
      setChoice(null);
    } catch (err) {
      setError(errorMessage(err, "Could not sign out. Try again."));
    } finally {
      setSigningOut(false);
    }
  };

  const choose = (next: LinkChoice) => {
    setError(null);
    setChoice(next);
  };

  if (phase.kind === "checking" || entering) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg">
        <Spinner size="lg" label="Checking link" />
      </div>
    );
  }

  if (phase.kind === "away") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg px-4">
        <ServerAway onRetry={retry} retrying={retrying} />
      </div>
    );
  }

  if (phase.kind === "throttled") {
    return (
      <AuthFrame>
        <LinkThrottledView key={phase.nonce} seconds={phase.retryAfter} retrying={retrying} onRetry={retry} />
      </AuthFrame>
    );
  }

  const { link } = phase;
  const view = linkView(link, me, choice);
  const user = me?.user ?? null;
  const goBack = () => void navigate({ to: user ? "/" : "/login", replace: true });
  const warnDrafts = hasUnsavedText();

  const page = () => {
    switch (view.kind) {
      case "invalid":
        return <LinkInvalidView signedIn={user !== null} onBack={goBack} />;
      case "archived":
        return (
          <LinkArchivedView workspaceName={view.workspaceName} signedIn={user !== null} onBack={goBack} />
        );
      case "member":
        return (
          <LinkMemberView
            workspaceName={view.workspace.name}
            username={user?.username ?? ""}
            onOpen={() => enter(view.workspace.slug)}
            onOtherAccount={() => choose("other-account")}
          />
        );
      case "join":
        return (
          <LinkJoinView
            workspace={{ id: view.link.workspaceId, name: view.link.workspaceName }}
            role={view.link.role}
            user={{ username: user?.username ?? "", email: user?.email ?? "" }}
            joining={joining}
            error={error}
            retryAfter={countdown.remaining}
            onJoin={() => void join(view.link)}
            onOtherAccount={() => choose("other-account")}
          />
        );
      case "switch":
        return (
          <LinkSignOutView
            heading="Switch account?"
            warnDrafts={warnDrafts}
            signingOut={signingOut}
            error={error}
            backLabel="Back"
            onSignOut={() => void handleSignOut()}
            onBack={() => choose(null)}
          >
            You’re signed in as {user?.username}. Sign out to join {view.link.workspaceName} with another
            account or create a new one.
          </LinkSignOutView>
        );
      case "wrong-person":
        return (
          <LinkSignOutView
            heading={`You’re signed in as ${user?.username}`}
            warnDrafts={warnDrafts}
            signingOut={signingOut}
            error={error}
            backLabel="Stay signed in"
            onSignOut={() => void handleSignOut()}
            onBack={() => void navigate({ to: "/", replace: true })}
          >
            This password reset link is for <strong className="font-medium text-ink">{view.username}</strong>.
            Sign out first to continue.
          </LinkSignOutView>
        );
      case "new":
        return (
          <LinkInviteForm
            token={token}
            workspaceName={view.link.workspaceName}
            role={view.link.role}
            onInvalid={checkAgain}
            onSuccess={(answer) => {
              setEntering(true);
              signInLocally(answer);
              enter(slugOf(answer, view.link));
            }}
            onSignIn={(username = "") => {
              setKnownName(username);
              choose("sign-in");
            }}
          />
        );
      case "sign-in":
        return (
          <SignInForm
            heading={
              <h2 className="break-words text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
                Sign in to join {view.link.workspaceName}
              </h2>
            }
            submitLabel="Sign in and join"
            username={knownName}
            onSignedIn={(answer) => {
              choose(null);
              // Somebody who is in it already is told so instead.
              if (!slugOf(answer, view.link)) void join(view.link);
            }}
            footer={
              <LinkSwitch text="Need a new account?" action="Create account" onSelect={() => choose(null)} />
            }
          />
        );
      case "reset":
        return (
          <LinkResetForm
            token={token}
            username={view.username}
            onInvalid={checkAgain}
            onSuccess={(answer) => {
              signInLocally(answer);
              toast({ title: "Password updated", variant: "success" });
              enter(null);
            }}
          />
        );
    }
  };

  return <AuthFrame>{page()}</AuthFrame>;
}
