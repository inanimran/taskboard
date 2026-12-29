import { useNavigate, useSearch } from "@tanstack/react-router";
import type { Account, UserRole } from "@taskboard/client";
import { canManageAccount, canManageMember } from "@taskboard/core/browser";
import { Key, Link2, Pencil, Plus, Power, Shield } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import {
  useAccounts,
  useCreateAccount,
  useCreateResetLink,
  useMe,
  useResetLinks,
  useRevokeResetLink,
  useServerRole,
  useServerWorkspaces,
  useUpdateAccount,
} from "../../api/hooks";
import { randomId } from "../../api/ownEvents";
import { linkAddress } from "../../components/link/linkLogic";
import { FIELD_LABEL } from "../../components/settings/formStyles";
import { ListState } from "../../components/settings/ListState";
import { PageHeading } from "../../components/settings/PageHeading";
import { AddPersonDialog } from "../../components/settings/people/AddPersonDialog";
import { EditPersonDialog } from "../../components/settings/people/EditPersonDialog";
import { LinkReadyDialog, type ReadyLink } from "../../components/settings/people/LinkReadyDialog";
import { OpenLinksSection } from "../../components/settings/people/OpenLinksSection";
import { PeopleRoster } from "../../components/settings/people/PeopleRoster";
import { RoleDialog } from "../../components/settings/people/RoleDialog";
import { focusRow, RowMenu } from "../../components/settings/people/RowMenu";
import { SetPasswordDialog } from "../../components/settings/people/SetPasswordDialog";
import { TurnOffDialog } from "../../components/settings/people/TurnOffDialog";
import { formatDateTime, formatRelativeTime } from "../../lib/date";
import { accountActions, canPickAdmin, linkIsOpen, peopleCounts, sortPeople } from "../../lib/peopleLogic";
import { activeWorkspaces } from "../../lib/places";
import { useRequestGuard } from "../../lib/requestGuard";
import { useClock } from "../../lib/useClock";
import { sortWorkspaces } from "../../lib/workspaceLogic";
import { Button, Select, useToast } from "../../ui";

/** An account in the shape of a list of people; `role` is the one on the server. */
type Row = Account & { role: UserRole };

type AccountsDialog =
  | { type: "add" }
  | { type: "link-ready"; link: ReadyLink; userId: string }
  | { type: "edit" | "role" | "password" | "turn-off"; account: Row }
  | null;

const NO_WORKSPACE = "none";

/** Every account on the server, for its owner and admins, without saying where anybody works. */
export function ServerAccountsPage() {
  const { q = "" } = useSearch({ strict: false }) as { q?: string };
  const navigate = useNavigate();
  const { data: me } = useMe();
  const meId = me?.user?.id ?? "";
  const serverRole = useServerRole();
  const allowed = canManageAccount(serverRole, "member");
  const accountsQuery = useAccounts(allowed);
  const resetLinksQuery = useResetLinks(allowed);
  const { data: workspaces = [] } = useServerWorkspaces(allowed);
  const createAccount = useCreateAccount();
  const updateAccount = useUpdateAccount();
  const createResetLink = useCreateResetLink();
  const revokeResetLink = useRevokeResetLink();
  const { tz, timeFormat } = useClock();
  const { toast } = useToast();
  const guard = useRequestGuard();

  const [dialog, setDialog] = useState<AccountsDialog>(null);
  const [newServerRole, setNewServerRole] = useState<"member" | "admin">("member");
  const [workspaceId, setWorkspaceId] = useState(NO_WORKSPACE);
  const [workspaceRole, setWorkspaceRole] = useState<"member" | "admin">("member");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const resetKeys = useRef(new Map<string, string>());
  const resetting = useRef(new Set<string>());

  const accounts = useMemo(
    () => sortPeople((accountsQuery.data ?? []).map((account) => ({ ...account, role: account.serverRole }))),
    [accountsQuery.data],
  );
  const usernames = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.username])),
    [accounts],
  );
  const openLinks = useMemo(
    () => (resetLinksQuery.data ?? []).filter((link) => linkIsOpen(link)),
    [resetLinksQuery.data],
  );
  /** Workspaces they may put somebody in: where they are an owner or admin themselves. */
  const ownWorkspaces = useMemo(
    () =>
      sortWorkspaces(activeWorkspaces(me?.workspaces).filter(({ role }) => canManageMember(role, "member"))),
    [me?.workspaces],
  );
  const chosen = ownWorkspaces.find((workspace) => workspace.id === workspaceId) ?? null;
  const roleThere = canPickAdmin(chosen?.role ?? null) ? workspaceRole : "member";
  const roleOnServer = canPickAdmin(serverRole) ? newServerRole : "member";
  const counts = peopleCounts(accounts);
  const isLoaded = accountsQuery.data !== undefined;

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 700);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const close = () => {
    if (dialog?.type === "add") requestAnimationFrame(() => addButtonRef.current?.focus());
    else if (dialog) focusRow(dialog.type === "link-ready" ? dialog.userId : dialog.account.id);
    setDialog(null);
  };
  const accountFor = (type: "edit" | "role" | "password" | "turn-off") =>
    dialog?.type === type ? dialog.account : null;
  const turningOff = accountFor("turn-off");

  const resetLink = async (account: Row) => {
    if (resetting.current.has(account.id)) return;
    resetting.current.add(account.id);
    const key = resetKeys.current.get(account.id) ?? randomId();
    resetKeys.current.set(account.id, key);
    const claim = guard.beginLatest();
    try {
      const created = await createResetLink.mutateAsync({ userId: account.id, idempotencyKey: key });
      resetKeys.current.delete(account.id);
      if (!claim.current()) return;
      setDialog({
        type: "link-ready",
        userId: account.id,
        link: {
          kind: "reset",
          username: account.username,
          url: linkAddress(window.location.origin, created.path),
        },
      });
    } catch (err) {
      // Without an answer the same key stays, so a retry replaces the link instead of making a second one.
      if (!isApiError(err) || (err.status !== 0 && err.status < 500)) resetKeys.current.delete(account.id);
      if (!claim.current()) return;
      toast({
        title: "Could not create the reset link",
        description: errorMessage(err, "Failed to create the reset link."),
        variant: "danger",
      });
    } finally {
      claim.end();
      resetting.current.delete(account.id);
    }
  };

  const turnOn = async (account: Row) => {
    try {
      await updateAccount.mutateAsync({ id: account.id, patch: { disabled: false } });
      toast({ title: `Turned on ${account.username}`, description: "They can sign in again." });
    } catch (err) {
      toast({
        title: "Could not turn on the account",
        description: errorMessage(err, "Failed to turn on the account."),
        variant: "danger",
      });
    }
  };

  const menuOf = (account: Row, className?: string) => {
    const actions = accountActions({ id: meId, serverRole }, account);
    if (!actions) return null;
    const open = (type: "edit" | "role" | "password" | "turn-off") => () => setDialog({ type, account });
    return (
      <RowMenu
        id={account.id}
        name={account.username}
        className={className}
        items={[
          [
            { label: "Edit details…", icon: Pencil, onSelect: open("edit") },
            ...(actions.role
              ? [
                  {
                    label: account.serverRole === "admin" ? "Make server member…" : "Make server admin…",
                    icon: Shield,
                    onSelect: open("role"),
                  },
                ]
              : []),
            { label: "Set password…", icon: Key, onSelect: open("password") },
            {
              label: "Create reset link",
              icon: Link2,
              disabledReason: actions.resetLinkDisabledReason,
              onSelect: () => void resetLink(account),
            },
          ],
          [
            actions.turnOff
              ? { label: "Turn off…", icon: Power, danger: true, onSelect: open("turn-off") }
              : { label: "Turn on", icon: Power, instant: true, onSelect: () => void turnOn(account) },
          ],
        ]}
      />
    );
  };

  return (
    <div className="space-y-4 pb-6">
      <PageHeading
        title="Accounts"
        count={
          isLoaded
            ? counts.off > 0
              ? `${counts.active} active · ${counts.off} turned off`
              : String(counts.total)
            : null
        }
        actions={
          <Button
            ref={addButtonRef}
            variant="primary"
            disabled={!isLoaded}
            onClick={() => {
              setNewServerRole("member");
              setWorkspaceId(NO_WORKSPACE);
              setWorkspaceRole("member");
              setDialog({ type: "add" });
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add account</span>
          </Button>
        }
      >
        <p>All accounts on this server. Turning an account off locks it out of every workspace.</p>
        {serverRole === "admin" && (
          <p>You can manage server members. Only the server owner can manage server admins.</p>
        )}
      </PageHeading>

      {!isLoaded ? (
        <ListState
          noun="accounts"
          failed={accountsQuery.isError}
          retrying={accountsQuery.isFetching}
          onRetry={() => void accountsQuery.refetch()}
        />
      ) : (
        <>
          {openLinks.length > 0 && (
            <OpenLinksSection
              title="Open reset links"
              links={openLinks}
              usernames={usernames}
              labelOf={(link) => (
                <span className="truncate">
                  Password reset for{" "}
                  <strong className="font-medium">{usernames.get(link.userId) ?? "someone"}</strong>
                </span>
              )}
              revokeLabelOf={(link) => `Revoke password reset for ${usernames.get(link.userId) ?? "someone"}`}
              revoke={(link) => revokeResetLink.mutateAsync(link.id)}
            />
          )}
          <PeopleRoster
            people={accounts}
            nouns="accounts"
            columns={{ person: "Account", role: "Server role", time: "Last active", wideRole: true }}
            meId={meId}
            timeOf={({ lastActivityAt }) =>
              lastActivityAt
                ? {
                    short: formatRelativeTime(lastActivityAt),
                    exact: formatDateTime(lastActivityAt, tz, timeFormat),
                    phone: `Active ${formatRelativeTime(lastActivityAt)}`,
                  }
                : { short: "Never", phone: "Never active" }
            }
            menuOf={menuOf}
            highlightedId={highlightedId}
            initialSearch={q}
            onSearchCleared={() => {
              if (q) void navigate({ to: ".", search: {}, replace: true });
            }}
          />
        </>
      )}

      <AddPersonDialog
        open={dialog?.type === "add"}
        onOpenChange={(open) => !open && close()}
        title="Add account"
        description="Share their password yourself — taskboard does not send email."
        submitLabel="Add account"
        choices={JSON.stringify([roleOnServer, chosen?.id, roleThere])}
        create={(input, idempotencyKey) =>
          createAccount.mutateAsync({
            ...input,
            serverRole: roleOnServer,
            ...(chosen ? { workspace: chosen.id, role: roleThere } : {}),
            idempotencyKey,
          })
        }
        onAdded={(created) => setHighlightedId(created.id)}
      >
        {(busy) => (
          <>
            {canPickAdmin(serverRole) ? (
              <div>
                <label htmlFor="add-account-server-role" className={FIELD_LABEL}>
                  Server role
                </label>
                <Select
                  id="add-account-server-role"
                  value={newServerRole}
                  onValueChange={(next) => setNewServerRole(next as "member" | "admin")}
                  options={ROLE_OPTIONS}
                  disabled={busy}
                />
              </div>
            ) : (
              <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
                Server role: Member{" "}
                <span className="text-ink-muted">· Only the server owner can add server admins.</span>
              </p>
            )}
            <div>
              <label htmlFor="add-account-workspace" className={FIELD_LABEL}>
                Workspace
              </label>
              <Select
                id="add-account-workspace"
                value={chosen?.id ?? NO_WORKSPACE}
                onValueChange={setWorkspaceId}
                options={[
                  { value: NO_WORKSPACE, label: "None (account only)" },
                  ...ownWorkspaces.map(({ id, name }) => ({ value: id, label: name })),
                ]}
                disabled={busy}
              />
            </div>
            {chosen &&
              (canPickAdmin(chosen.role) ? (
                <div>
                  <label htmlFor="add-account-workspace-role" className={FIELD_LABEL}>
                    Workspace role
                  </label>
                  <Select
                    id="add-account-workspace-role"
                    value={workspaceRole}
                    onValueChange={(next) => setWorkspaceRole(next as "member" | "admin")}
                    options={ROLE_OPTIONS}
                    disabled={busy}
                  />
                </div>
              ) : (
                <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
                  Workspace role: Member{" "}
                  <span className="text-ink-muted">· Only the workspace owner can add admins.</span>
                </p>
              ))}
          </>
        )}
      </AddPersonDialog>
      <LinkReadyDialog link={dialog?.type === "link-ready" ? dialog.link : null} onClose={close} />
      <EditPersonDialog user={accountFor("edit")} onClose={close} />
      <SetPasswordDialog user={accountFor("password")} onClose={close} />
      <RoleDialog
        person={accountFor("role")}
        where="server"
        adminText="Server admins can manage member accounts, reset passwords, create workspaces, and change workspace addresses. They cannot see inside workspaces they don’t belong to."
        memberText="They will no longer manage accounts or workspaces on this server. Their roles in workspaces stay. Any open reset links they created will stop working."
        save={(id, role) => updateAccount.mutateAsync({ id, patch: { serverRole: role } })}
        onClose={close}
      />
      <TurnOffDialog
        account={turningOff}
        owned={workspaces.filter(({ owner }) => owner.id === turningOff?.id).map(({ name }) => name)}
        onClose={close}
      />
    </div>
  );
}

const ROLE_OPTIONS = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
];
