import type { UserRole } from "@taskboard/client";
import { type ReactNode, useEffect } from "react";
import { cn } from "../../lib/cn";
import { roleLabel } from "../../lib/peopleLogic";
import { useCountdown } from "../../lib/useCountdown";
import { Button } from "../../ui";
import { FormAlert } from "../FormAlert";
import { WorkspaceMark } from "../WorkspaceMark";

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

const HEADING =
  "break-words text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]";
const TEXT = "mt-1 break-words text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]";

/** The quiet line below a form that leads to the other one. */
export function LinkSwitch({
  text,
  action,
  onSelect,
}: {
  text: string;
  action: string;
  onSelect: () => void;
}) {
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-1 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
      <span>{text}</span>
      <button
        type="button"
        onClick={onSelect}
        className="inline-flex min-h-6 cursor-pointer items-center rounded-[var(--radius-sm)] px-1 font-medium text-accent hover:text-accent-hover hover:underline pointer-coarse:min-h-[var(--tb-hit-sm)]"
      >
        {action}
      </button>
    </p>
  );
}

export function LinkArchivedView({
  workspaceName,
  signedIn,
  onBack,
}: {
  workspaceName: string;
  signedIn: boolean;
  onBack: () => void;
}) {
  return (
    <div>
      <h2 className={HEADING}>This workspace is archived</h2>
      <p className={TEXT}>
        {workspaceName} is archived and can’t be joined right now. Ask its owner to bring it back, or ask for
        a new link later.
      </p>
      <Button variant="secondary" className="mt-4 w-full" onClick={onBack}>
        {signedIn ? "Back to Home" : "Back to sign in"}
      </Button>
    </div>
  );
}

export function LinkMemberView({
  workspaceName,
  username,
  onOpen,
  onOtherAccount,
}: {
  workspaceName: string;
  username: string;
  onOpen: () => void;
  onOtherAccount: () => void;
}) {
  return (
    <div>
      <h2 className={HEADING}>You’re already in {workspaceName}</h2>
      <p className={TEXT}>
        Signed in as <strong className="font-medium text-ink">{username}</strong>. This link was not used.
      </p>
      <div className="mt-4 flex flex-col gap-2">
        <Button variant="primary" className="w-full" autoFocus onClick={onOpen}>
          <span className="truncate">Open {workspaceName}</span>
        </Button>
        <Button variant="ghost" className="w-full" onClick={onOtherAccount}>
          Use a different account
        </Button>
      </div>
    </div>
  );
}

export function LinkJoinView({
  workspace,
  role,
  user,
  joining,
  error,
  retryAfter,
  onJoin,
  onOtherAccount,
}: {
  workspace: { id: string; name: string };
  role: UserRole;
  user: { username: string; email: string };
  joining: boolean;
  error: string | null;
  retryAfter: number;
  onJoin: () => void;
  onOtherAccount: () => void;
}) {
  const locked = retryAfter > 0;
  return (
    <div>
      <h2 className={HEADING}>Join {workspace.name}</h2>
      <div className="mt-3 flex items-center gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-3">
        <WorkspaceMark workspace={workspace} size="lg" />
        <div className="min-w-0">
          <div
            className="truncate text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
            title={workspace.name}
          >
            {workspace.name}
          </div>
          <div className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            Role: {roleLabel(role)}
          </div>
        </div>
      </div>
      <p className={cn(TEXT, "mt-3!")}>
        You’re signed in as <strong className="font-medium text-ink">{user.username}</strong> ({user.email}).
      </p>
      {error && (
        <div className="mt-3">
          <FormAlert retryAfter={retryAfter}>{error}</FormAlert>
        </div>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <Button
          variant="primary"
          className="w-full"
          autoFocus
          loading={joining}
          disabled={locked}
          onClick={onJoin}
        >
          <span className="truncate">{locked ? `Locked (${retryAfter}s)` : `Join as ${user.username}`}</span>
        </Button>
        <Button variant="ghost" className="w-full" disabled={joining} onClick={onOtherAccount}>
          Use a different account
        </Button>
      </div>
    </div>
  );
}

/** Asks before signing out, which also clears unsaved text of whoever is signed in. */
export function LinkSignOutView({
  heading,
  children,
  warnDrafts,
  signingOut,
  error,
  backLabel,
  onSignOut,
  onBack,
}: {
  heading: string;
  children: ReactNode;
  warnDrafts: boolean;
  signingOut: boolean;
  error: string | null;
  backLabel: string;
  onSignOut: () => void;
  onBack: () => void;
}) {
  return (
    <div>
      <h2 className={HEADING}>{heading}</h2>
      <p className={TEXT}>{children}</p>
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
        <Button variant="ghost" className="w-full" disabled={signingOut} onClick={onBack}>
          {backLabel}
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
