import { useState } from "react";
import { useMe } from "../../api/hooks";
import { ChangeEmailDialog } from "../../components/settings/account/ChangeEmailDialog";
import { ChangePasswordDialog } from "../../components/settings/account/ChangePasswordDialog";
import { ChangeUsernameDialog } from "../../components/settings/account/ChangeUsernameDialog";
import { CARD_CLASS } from "../../components/settings/formStyles";
import { SessionSection } from "../../components/settings/SessionSection";
import { OwnWorkspacesSection } from "../../components/settings/workspaces/OwnWorkspacesSection";
import { activeWorkspaces } from "../../lib/places";
import { useOptionalWorkspace } from "../../lib/workspace";
import { roleBadges } from "../../lib/workspaceLogic";
import { Badge, Button } from "../../ui";

type AccountDialog = "username" | "email" | "password" | null;

export function AccountPage() {
  const { data: me } = useMe();
  const user = me?.user;
  const workspace = useOptionalWorkspace();
  const badges = user
    ? roleBadges({
        serverRole: user.serverRole,
        workspaceRole: workspace?.role ?? null,
        workspaceName: workspace?.name ?? null,
        several: activeWorkspaces(me?.workspaces).length > 1,
      })
    : [];
  const [dialog, setDialog] = useState<AccountDialog>(null);
  const username = user?.username ?? "";
  const email = user?.email ?? "";

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
          Account
        </h1>
        <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          Your sign-in details and session.
        </p>
      </div>

      <section className={CARD_CLASS}>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2
            className="truncate text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6"
            title={username}
          >
            {username}
          </h2>
          {badges.map((badge) => (
            <Badge key={badge} variant="neutral" className="min-w-0 shrink">
              <span className="truncate">{badge}</span>
            </Badge>
          ))}
        </div>
        <ul className="mt-3 divide-y divide-border border-t border-border">
          <li className="flex items-center justify-between gap-3 py-2 pointer-coarse:min-h-[var(--tb-row-h)]">
            <div className="min-w-0">
              <div className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                Username
              </div>
              <div
                className="truncate text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
                title={username}
              >
                {username}
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              aria-label="Change username"
              onClick={() => setDialog("username")}
            >
              Change
            </Button>
          </li>
          <li className="flex items-center justify-between gap-3 py-2 pointer-coarse:min-h-[var(--tb-row-h)]">
            <div className="min-w-0">
              <div className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                Email
              </div>
              <div
                className="truncate text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
                title={email}
              >
                {email}
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              aria-label="Change email"
              onClick={() => setDialog("email")}
            >
              Change
            </Button>
          </li>
          <li className="flex items-center justify-between gap-3 py-2 pointer-coarse:min-h-[var(--tb-row-h)]">
            <div className="min-w-0">
              <div className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                Password
              </div>
              <div className="text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
                Signs out other browsers; agent keys stay active.
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              aria-label="Change password"
              onClick={() => setDialog("password")}
            >
              Change
            </Button>
          </li>
        </ul>
      </section>

      <OwnWorkspacesSection />
      <SessionSection />

      <ChangeUsernameDialog
        open={dialog === "username"}
        onOpenChange={(open) => setDialog(open ? "username" : null)}
        currentUsername={username}
      />
      <ChangeEmailDialog
        open={dialog === "email"}
        onOpenChange={(open) => setDialog(open ? "email" : null)}
        currentEmail={email}
      />
      <ChangePasswordDialog
        open={dialog === "password"}
        onOpenChange={(open) => setDialog(open ? "password" : null)}
      />
    </div>
  );
}
