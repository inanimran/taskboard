import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { InspectedLink, LoginResponse } from "@taskboard/client";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage, isApiError } from "../api/client";
import { useLogout, useMe } from "../api/hooks";
import { queryKeys } from "../api/keys";
import { type Me, meOf } from "../api/me";
import { AuthFrame } from "../components/AuthFrame";
import { LinkInviteForm } from "../components/link/LinkInviteForm";
import { LinkResetForm } from "../components/link/LinkResetForm";
import { LinkInvalidView, LinkSignedInView, LinkThrottledView } from "../components/link/LinkStatusViews";
import {
  classifyLinkError,
  gateLink,
  initialLinkRequest,
  type LinkGate,
  type LinkRequest,
  linkAnswerIsCurrent,
  nextLinkRequest,
  tokenFromHash,
} from "../components/link/linkLogic";
import { hasFailedAdds } from "../components/quick-add/failedAdds";
import { ServerAway } from "../components/states/ServerAway";
import { hasUnsavedDraftText } from "../components/task-pane/drafts";
import { Spinner, useToast } from "../ui";

type Phase =
  | { kind: "checking" }
  | { kind: "away" }
  | { kind: "invalid"; signedIn: boolean }
  | { kind: "throttled"; retryAfter: number; nonce: number }
  | {
      kind: "signout";
      signedInAs: string;
      target: string | null;
      linkKind: "invite" | "reset";
      link: InspectedLink;
    }
  | { kind: "form"; link: InspectedLink; signedIn: boolean };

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
    token ? { kind: "checking" } : { kind: "invalid", signedIn: false },
  );
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const silentRef = useRef(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const logout = useLogout();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: me } = useMe();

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
      setSignOutError(null);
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
      const [meRes, linkRes] = await Promise.allSettled([api.auth.me(), api.auth.inspectLink(token)]);
      if (
        cancelled ||
        !linkAnswerIsCurrent(generation, currentRequestRef.current.generation) ||
        currentRequestRef.current.token !== requestToken
      ) {
        return;
      }
      setRetrying(false);
      const meUnauthorized =
        meRes.status === "rejected" && isApiError(meRes.reason) && meRes.reason.status === 401;
      const meUser = meRes.status === "fulfilled" ? meRes.value.user : null;
      const signedIn = Boolean(meUser);
      if (linkRes.status === "rejected") {
        const info = classifyLinkError(linkRes.reason);
        if (info.kind === "throttled") {
          setPhase({ kind: "throttled", retryAfter: info.retryAfterSeconds ?? 60, nonce: attempt });
        } else if (info.kind === "invalid") {
          setPhase({ kind: "invalid", signedIn });
        } else {
          setPhase({ kind: "away" });
        }
        return;
      }
      if (meRes.status === "rejected" && !meUnauthorized) {
        setPhase({ kind: "away" });
        return;
      }
      const gate: LinkGate = gateLink(linkRes.value, meUser?.username ?? null);
      if (gate.kind === "signout") {
        setPhase({
          kind: "signout",
          signedInAs: gate.signedInAs,
          target: gate.target,
          linkKind: gate.linkKind,
          link: linkRes.value,
        });
      } else if (gate.kind === "invalid") {
        setPhase({ kind: "invalid", signedIn });
      } else {
        setPhase({ kind: "form", link: linkRes.value, signedIn });
      }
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

  const finish = (kind: "invite" | "reset", answer: LoginResponse) => {
    qc.setQueryData<Me>(queryKeys.auth, meOf(answer));
    void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0] });
    if (kind === "reset") toast({ title: "Password updated", variant: "success" });
    forgetLinkToken();
    void navigate({ to: "/", replace: true });
  };

  const handleInvalid = () => {
    setPhase((current) =>
      current.kind === "form" ? { kind: "invalid", signedIn: current.signedIn } : current,
    );
  };

  const handleSignOut = async () => {
    if (phase.kind !== "signout" || signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    try {
      await logout.mutateAsync();
      setPhase({ kind: "form", link: phase.link, signedIn: false });
    } catch (err) {
      setSignOutError(errorMessage(err, "Could not sign out. Try again."));
    } finally {
      setSigningOut(false);
    }
  };

  if (phase.kind === "checking") {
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

  if (phase.kind === "invalid") {
    const signedIn = phase.signedIn || Boolean(me?.user);
    return (
      <AuthFrame>
        <LinkInvalidView
          signedIn={signedIn}
          onBack={() => void navigate({ to: signedIn ? "/" : "/login", replace: true })}
        />
      </AuthFrame>
    );
  }

  if (phase.kind === "signout") {
    return (
      <AuthFrame>
        <LinkSignedInView
          signedInAs={phase.signedInAs}
          target={phase.target}
          linkKind={phase.linkKind}
          warnDrafts={hasUnsavedDraftText() || hasFailedAdds()}
          signingOut={signingOut}
          error={signOutError}
          onSignOut={() => void handleSignOut()}
          onStay={() => void navigate({ to: "/", replace: true })}
        />
      </AuthFrame>
    );
  }

  if (phase.link.kind === "invite") {
    return (
      <AuthFrame>
        <LinkInviteForm
          token={token}
          onInvalid={handleInvalid}
          onSuccess={(user) => finish("invite", user)}
        />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame>
      <LinkResetForm
        token={token}
        username={phase.link.username}
        onInvalid={handleInvalid}
        onSuccess={(user) => finish("reset", user)}
      />
    </AuthFrame>
  );
}
