import { useNavigate } from "@tanstack/react-router";
import type { AdminUser, FormerUser, UserListItem, UserRole } from "@taskboard/client";
import { ArrowUpRight, Key, Link2, Plus, Shield, UserMinus, UserRoundCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAddPerson,
  useAllTokens,
  useInvites,
  useMe,
  useRevokeInvite,
  useServerRole,
  useSetMemberRole,
  useSettings,
  useUsers,
} from "../../api/hooks";
import { Avatar } from "../../components/Avatar";
import {
  CARD_CLASS,
  CARD_SUBTITLE_CLASS,
  CARD_TITLE_CLASS,
  FIELD_LABEL,
} from "../../components/settings/formStyles";
import { ListState } from "../../components/settings/ListState";
import { PageHeading } from "../../components/settings/PageHeading";
import { AddPersonDialog } from "../../components/settings/people/AddPersonDialog";
import { CreateLinkDialog } from "../../components/settings/people/CreateLinkDialog";
import { LinkReadyDialog, type ReadyLink } from "../../components/settings/people/LinkReadyDialog";
import { OpenLinksSection } from "../../components/settings/people/OpenLinksSection";
import { OpenTasksDialog } from "../../components/settings/people/OpenTasksDialog";
import { PeopleRoster } from "../../components/settings/people/PeopleRoster";
import { PersonKeysDialog } from "../../components/settings/people/PersonKeysDialog";
import { RoleDialog } from "../../components/settings/people/RoleDialog";
import { focusRow, RowMenu, type RowMenuItem } from "../../components/settings/people/RowMenu";
import { HandOverWorkspaceDialog } from "../../components/settings/workspaces/HandOverWorkspaceDialog";
import { RemoveMemberDialog } from "../../components/settings/workspaces/RemoveMemberDialog";
import { formatDateTime, formatRelativeTime, safeTimezone, timeFormatOf } from "../../lib/date";
import {
  activeKeyCount,
  canPickAdmin,
  linkIsOpen,
  memberActions,
  memberScope,
  peopleCounts,
  roleLabel,
  sortPeople,
} from "../../lib/peopleLogic";
import { useWorkspace, useWorkspaceParams } from "../../lib/workspace";
import { Badge, Button, Select } from "../../ui";

type MembersDialog =
  | { type: "add" }
  | { type: "create-link" }
  | { type: "link-ready"; link: ReadyLink }
  | { type: "role" | "keys" | "hand-over" | "remove"; user: AdminUser }
  | { type: "open-tasks"; user: Pick<AdminUser, "id" | "username"> }
  | null;

const isMember = (user: UserListItem): user is AdminUser => "email" in user;
const isFormer = (user: UserListItem): user is FormerUser => "former" in user;

/** The people of this workspace: links into it, roles in it, their keys here, and who left tasks behind. */
export function MembersPage() {
  const workspace = useWorkspace();
  const params = useWorkspaceParams();
  const navigate = useNavigate();
  const { data: me } = useMe();
  const serverRole = useServerRole();
  const meId = me?.user?.id ?? "";
  const { role } = workspace;
  const usersQuery = useUsers();
  const invitesQuery = useInvites();
  const tokensQuery = useAllTokens();
  const revokeInvite = useRevokeInvite();
  const setRole = useSetMemberRole();
  const addPerson = useAddPerson();
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);

  const [dialog, setDialog] = useState<MembersDialog>(null);
  const [newRole, setNewRole] = useState<"member" | "admin">("member");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const linkButtonRef = useRef<HTMLButtonElement>(null);

  const members = useMemo(() => sortPeople((usersQuery.data ?? []).filter(isMember)), [usersQuery.data]);
  const former = useMemo(
    () => (usersQuery.data ?? []).filter(isFormer).filter((user) => (user.openTasks ?? 0) > 0),
    [usersQuery.data],
  );
  const usernames = useMemo(
    () => new Map((usersQuery.data ?? []).map((user) => [user.id, user.username])),
    [usersQuery.data],
  );
  const openInvites = useMemo(
    () => (invitesQuery.data ?? []).filter((link) => linkIsOpen(link)),
    [invitesQuery.data],
  );
  const others = useMemo(() => members.filter((user) => !user.disabled && user.id !== meId), [members, meId]);
  const counts = peopleCounts(members);
  const isLoaded = usersQuery.data !== undefined;
  const actor = { id: meId, role, serverRole };
  // Typing in somebody's details makes an account, which takes a role on the server too.
  const canAdd = serverRole === "owner" || serverRole === "admin";
  const scope = memberScope(role, serverRole);
  const addRole: UserRole = canPickAdmin(role) ? newRole : "member";

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 700);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const close = () => {
    if (dialog?.type === "add") requestAnimationFrame(() => addButtonRef.current?.focus());
    else if (dialog?.type === "create-link" || dialog?.type === "link-ready") {
      requestAnimationFrame(() => linkButtonRef.current?.focus());
    } else if (dialog) focusRow(dialog.user.id);
    setDialog(null);
  };
  const userFor = (type: "role" | "keys" | "hand-over" | "remove") =>
    dialog?.type === type ? dialog.user : null;
  const handOverTo = userFor("hand-over");

  const menuOf = (user: AdminUser, className?: string) => {
    const actions = memberActions(actor, user);
    if (!actions) return null;
    const keys = activeKeyCount(tokensQuery.data ?? [], user.id);
    const about: RowMenuItem[] = [
      ...(actions.role
        ? [
            {
              label: user.role === "admin" ? "Make member…" : "Make admin…",
              icon: Shield,
              onSelect: () => setDialog({ type: "role", user }),
            },
          ]
        : []),
      ...(actions.handOver
        ? [
            {
              label: "Hand over ownership…",
              icon: UserRoundCheck,
              onSelect: () => setDialog({ type: "hand-over", user }),
            },
          ]
        : []),
      {
        label: `Agent keys${keys > 0 ? ` (${keys})` : ""}…`,
        icon: Key,
        onSelect: () => setDialog({ type: "keys", user }),
      },
    ];
    const remove: RowMenuItem[] = [
      {
        label: "Remove from workspace…",
        icon: UserMinus,
        danger: true,
        onSelect: () => setDialog({ type: "remove", user }),
      },
    ];
    const account: RowMenuItem[] = actions.account
      ? [
          {
            label: "Manage account on server",
            icon: ArrowUpRight,
            onSelect: () =>
              void navigate({
                to: "/$workspaceSlug/settings/server/accounts",
                params,
                search: { q: user.username },
              }),
          },
        ]
      : [];
    return (
      <RowMenu id={user.id} name={user.username} items={[about, remove, account]} className={className} />
    );
  };

  const createLinkButton = (
    <Button
      ref={linkButtonRef}
      variant={canAdd ? "secondary" : "primary"}
      disabled={!isLoaded}
      onClick={() => setDialog({ type: "create-link" })}
    >
      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
      <span>Create invite link</span>
    </Button>
  );

  return (
    <div className="space-y-4 pb-6">
      <PageHeading
        title="Members"
        count={
          isLoaded
            ? counts.off > 0
              ? `${counts.active} active · ${counts.off} turned off`
              : String(counts.total)
            : null
        }
        actions={
          <>
            {createLinkButton}
            {canAdd && (
              <Button
                ref={addButtonRef}
                variant="primary"
                disabled={!isLoaded}
                onClick={() => {
                  setNewRole("member");
                  setDialog({ type: "add" });
                }}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Add person</span>
              </Button>
            )}
          </>
        }
      >
        {scope && <p>{scope}</p>}
      </PageHeading>

      {!isLoaded ? (
        <ListState
          noun="members"
          failed={usersQuery.isError}
          retrying={usersQuery.isFetching}
          onRetry={() => void usersQuery.refetch()}
        />
      ) : (
        <>
          {openInvites.length > 0 && (
            <OpenLinksSection
              title="Open invite links"
              links={openInvites}
              usernames={usernames}
              labelOf={(link) => (
                <>
                  <span className="shrink-0 font-medium">Invite</span>
                  <Badge variant="neutral">{roleLabel(link.role)}</Badge>
                </>
              )}
              revokeLabelOf={(link) => `Revoke ${roleLabel(link.role)} invite`}
              revoke={(link) => revokeInvite.mutateAsync(link.id)}
            />
          )}
          <PeopleRoster
            people={members}
            nouns="members"
            columns={{ person: "Member", role: "Role", time: "Joined" }}
            meId={meId}
            timeOf={({ joinedAt }) => ({
              short: formatRelativeTime(joinedAt),
              exact: formatDateTime(joinedAt, tz, timeFormat),
              phone: `Joined ${formatRelativeTime(joinedAt)}`,
            })}
            openTasksOf={(user) => ({
              count: user.openTasks ?? 0,
              onOpen: memberActions(actor, user) ? () => setDialog({ type: "open-tasks", user }) : null,
            })}
            menuOf={menuOf}
            highlightedId={highlightedId}
            footer={
              members.length === 1 && members[0]?.id === meId ? (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-subtle/45 p-4">
                  <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
                    You’re the only person in this workspace. Create an invite link
                    {canAdd && " or add someone"}.
                  </p>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setDialog({ type: "create-link" })}>
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Create invite link</span>
                    </Button>
                    {canAdd && (
                      <Button size="sm" variant="secondary" onClick={() => setDialog({ type: "add" })}>
                        Add person
                      </Button>
                    )}
                  </div>
                </div>
              ) : undefined
            }
          />
          {former.length > 0 && (
            <section className={CARD_CLASS}>
              <div className="flex items-baseline gap-1.5">
                <h2 className={CARD_TITLE_CLASS}>Former members</h2>
                <span className="text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                  {former.length}
                </span>
              </div>
              <p className={CARD_SUBTITLE_CLASS}>
                Removed from this workspace, with open tasks still assigned to them.
              </p>
              <ul className="mt-3 divide-y divide-border border-t border-border">
                {former.map((user) => (
                  <li
                    key={user.id}
                    className="flex items-center gap-2 pt-2 pb-2 last:pb-0 pointer-coarse:min-h-[var(--tb-row-h)]"
                  >
                    <Avatar user={{ ...user, disabled: true, removed: true }} />
                    <span
                      className="min-w-0 truncate text-sm font-medium text-ink-muted pointer-coarse:text-[length:var(--tb-text-body)]"
                      title={user.username}
                    >
                      {user.username}
                    </span>
                    <Badge variant="neutral">Removed</Badge>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="ml-auto tabular-nums"
                      data-row-menu={user.id}
                      onClick={() => setDialog({ type: "open-tasks", user })}
                    >
                      {user.openTasks} open {user.openTasks === 1 ? "task" : "tasks"}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <AddPersonDialog
        open={dialog?.type === "add"}
        onOpenChange={(open) => !open && close()}
        title={`Add person to ${workspace.name}`}
        description="Creates an account and adds them here. Share their password yourself — taskboard does not send email. Already have an account? Send an invite link instead."
        submitLabel="Add person"
        choices={addRole}
        create={(input, idempotencyKey) => addPerson.mutateAsync({ ...input, role: addRole, idempotencyKey })}
        onAdded={(created) => setHighlightedId(created.id)}
      >
        {(busy) =>
          canPickAdmin(role) ? (
            <div>
              <label htmlFor="add-person-role" className={FIELD_LABEL}>
                Workspace role
              </label>
              <Select
                id="add-person-role"
                value={newRole}
                onValueChange={(next) => setNewRole(next as "member" | "admin")}
                options={[
                  { value: "member", label: "Member" },
                  { value: "admin", label: "Admin" },
                ]}
                disabled={busy}
              />
            </div>
          ) : (
            <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
              Role: Member <span className="text-ink-muted">· Only the workspace owner can add admins.</span>
            </p>
          )
        }
      </AddPersonDialog>
      <CreateLinkDialog
        open={dialog?.type === "create-link"}
        onOpenChange={(open) => !open && close()}
        actorRole={role}
        onCreated={(ready) =>
          setDialog({
            type: "link-ready",
            link: { kind: "invite", workspaceName: workspace.name, ...ready },
          })
        }
      />
      <LinkReadyDialog link={dialog?.type === "link-ready" ? dialog.link : null} onClose={close} />
      <RoleDialog
        person={userFor("role")}
        adminText="Admins can invite and remove members, revoke member agent keys, and change shared settings in this workspace."
        memberText="They will no longer manage people or shared settings here. Any open links they created will stop working."
        save={(id, next) => setRole.mutateAsync({ id, role: next })}
        onClose={close}
      />
      <HandOverWorkspaceDialog
        open={handOverTo !== null}
        workspace={workspace}
        people={others}
        initialId={handOverTo?.id ?? null}
        onClose={close}
      />
      <PersonKeysDialog
        user={userFor("keys")}
        tokens={tokensQuery.data}
        loading={tokensQuery.isLoading}
        failed={tokensQuery.isError}
        retrying={tokensQuery.isFetching}
        onRetry={() => void tokensQuery.refetch()}
        onClose={close}
      />
      <RemoveMemberDialog
        user={userFor("remove")}
        workspace={workspace}
        onClose={close}
        onRemoved={(user) => setDialog({ type: "open-tasks", user })}
      />
      <OpenTasksDialog user={dialog?.type === "open-tasks" ? dialog.user : null} onClose={close} />
    </div>
  );
}
