import { useEffect } from "react";
import { useCountdown } from "../../lib/useCountdown";
import { Button } from "../../ui";
import { FormAlert } from "../FormAlert";

export function LinkInvalidView({ signedIn, onBack }: { signedIn: boolean; onBack: () => void }) {
  return (
    <div>
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
        This link no longer works
      </h2>
      <p className="mt-1 text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
        It may have expired, already been used, or been revoked. Ask an admin for a new link.
      </p>
      <Button variant="secondary" className="mt-4 w-full" onClick={onBack}>
        {signedIn ? "Back to Home" : "Back to sign in"}
      </Button>
    </div>
  );
}

export function LinkSignedInView({
  signedInAs,
  target,
  linkKind,
  warnDrafts,
  signingOut,
  error,
  onSignOut,
  onStay,
}: {
  signedInAs: string;
  target: string | null;
  linkKind: "invite" | "reset";
  warnDrafts: boolean;
  signingOut: boolean;
  error: string | null;
  onSignOut: () => void;
  onStay: () => void;
}) {
  return (
    <div>
      <h2 className="break-words text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
        You’re signed in as {signedInAs}
      </h2>
      <p className="mt-1 text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
        {linkKind === "invite" ? (
          "Sign out first to create a new account with this link."
        ) : (
          <>
            This password reset link is for <strong className="font-medium text-ink">{target}</strong>. Sign
            out first to continue.
          </>
        )}
      </p>
      {warnDrafts && (
        <p className="mt-2 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          Unsaved drafts on this device will be cleared.
        </p>
      )}
      {error && (
        <div className="mt-3">
          <FormAlert>{error}</FormAlert>
        </div>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <Button variant="primary" className="w-full" loading={signingOut} onClick={onSignOut}>
          Sign out and continue
        </Button>
        <Button variant="ghost" className="w-full" disabled={signingOut} onClick={onStay}>
          Stay signed in
        </Button>
      </div>
    </div>
  );
}

export function LinkThrottledView({
  seconds,
  retrying,
  onRetry,
}: {
  seconds: number;
  retrying: boolean;
  onRetry: () => void;
}) {
  const countdown = useCountdown();
  useEffect(() => {
    countdown.start(seconds);
  }, [seconds, countdown.start]);
  const locked = countdown.remaining > 0;
  return (
    <div>
      <FormAlert retryAfter={countdown.remaining}>Too many failed attempts.</FormAlert>
      <Button
        variant="primary"
        className="mt-3 w-full"
        disabled={locked}
        loading={retrying}
        onClick={onRetry}
      >
        {locked ? `Locked (${countdown.remaining}s)` : "Try again"}
      </Button>
    </div>
  );
}
