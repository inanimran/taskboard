import type { AdminUser, UserListItem, UserRole } from "@taskboard/client";
import { Link2, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import {
  useAllTokens,
  useCreateUserLink,
  useMe,
  useUpdateUser,
  useUserLinks,
  useUsers,
} from "../../api/hooks";
import { randomId } from "../../api/ownEvents";
import { linkAddress } from "../../components/link/linkLogic";
import { AddPersonDialog } from "../../components/settings/people/AddPersonDialog";
import { CreateLinkDialog } from "../../components/settings/people/CreateLinkDialog";
import { EditPersonDialog } from "../../components/settings/people/EditPersonDialog";
import { LinkReadyDialog, type ReadyLink } from "../../components/settings/people/LinkReadyDialog";
import { OpenLinksSection } from "../../components/settings/people/OpenLinksSection";
import { OpenTasksDialog } from "../../components/settings/people/OpenTasksDialog";
import { PeopleRoster } from "../../components/settings/people/PeopleRoster";
import { PersonKeysDialog } from "../../components/settings/people/PersonKeysDialog";
import { RoleDialog } from "../../components/settings/people/RoleDialog";
import { SetPasswordDialog } from "../../components/settings/people/SetPasswordDialog";
import { TurnOffDialog } from "../../components/settings/people/TurnOffDialog";
import { activeKeyCount, linkIsOpen, peopleCounts, sortPeople } from "../../lib/peopleLogic";
import { useRequestGuard } from "../../lib/requestGuard";
import { canViewSharedSettings, showsAdminScope } from "../../lib/settingsSections";
import { Button, Spinner, useToast } from "../../ui";

type FocusKey = "add" | "create-link" | `person:${string}`;

type PeopleDialog =
  | { type: "add"; focus: "add" }
  | { type: "create-link"; focus: "create-link" }
  | { type: "link-ready"; link: ReadyLink; focus: FocusKey }
  | { type: "edit"; user: AdminUser; focus: FocusKey }
  | { type: "role"; user: AdminUser; focus: FocusKey }
  | { type: "password"; user: AdminUser; focus: FocusKey }
  | { type: "keys"; user: AdminUser; focus: FocusKey }
  | { type: "turn-off"; user: AdminUser; focus: FocusKey }
  | { type: "open-tasks"; user: AdminUser; focus: FocusKey }
  | null;

function isAdminUser(user: UserListItem): user is AdminUser {
  return "email" in user;
}

export function PeoplePage() {
  const { data: me } = useMe();
  const role = me?.user?.role ?? null;
  const actorId = me?.user?.id ?? null;
  const allowed = canViewSharedSettings(role);
  const usersQuery = useUsers(allowed);
  const linksQuery = useUserLinks(allowed);
  const allTokensQuery = useAllTokens(allowed);
  const updateUser = useUpdateUser();
  const createLink = useCreateUserLink();
  const resetGuard = useRequestGuard();
  const { toast } = useToast();

  const [dialog, setDialog] = useState<PeopleDialog>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [showColdSpinner, setShowColdSpinner] = useState(false);
  const resetKeys = useRef(new Map<string, string>());
  const resetting = useRef(new Set<string>());
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const createLinkButtonRef = useRef<HTMLButtonElement>(null);

  const focusReturn = (key: FocusKey) => {
    requestAnimationFrame(() => {
      if (key === "add") {
        addButtonRef.current?.focus();
      } else if (key === "create-link") {
        createLinkButtonRef.current?.focus();
      } else {
        const id = key.slice("person:".length);
        const triggers = Array.from(document.querySelectorAll<HTMLElement>(`[data-person-menu="${id}"]`));
        triggers.find((trigger) => trigger.getClientRects().length > 0)?.focus();
      }
    });
  };

  const closeDialog = () => {
    const focus = dialog?.focus;
    setDialog(null);
    if (focus) focusReturn(focus);
  };

  const people = useMemo(() => {
    const list = (usersQuery.data ?? []).filter(isAdminUser);
    return sortPeople(list);
  }, [usersQuery.data]);
  const counts = useMemo(() => peopleCounts(people), [people]);
  const usernames = useMemo(() => new Map(people.map((user) => [user.id, user.username])), [people]);
  const keyCounts = useMemo(() => {
    const map = new Map<string, number>();
    const tokens = allTokensQuery.data ?? [];
    for (const user of people) map.set(user.id, activeKeyCount(tokens, user.id));
    return map;
  }, [people, allTokensQuery.data]);
  const openLinks = useMemo(() => {
    const now = new Date();
    return (linksQuery.data ?? []).filter((link) => linkIsOpen(link, now));
  }, [linksQuery.data]);

  useEffect(() => {
    if (!usersQuery.isLoading || usersQuery.data) {
      setShowColdSpinner(false);
      return;
    }
    const timer = window.setTimeout(() => setShowColdSpinner(true), 300);
    return () => window.clearTimeout(timer);
  }, [usersQuery.isLoading, usersQuery.data]);

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 700);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  const hasRoster = Boolean(usersQuery.data);
  const failed = usersQuery.isError && !usersQuery.data;
  const countText =
    counts.off > 0 ? `${counts.active} active · ${counts.off} turned off` : String(counts.total);

  const resetLink = async (user: AdminUser) => {
    if (resetting.current.has(user.id)) return;
    resetting.current.add(user.id);
    const key = resetKeys.current.get(user.id) ?? randomId();
    resetKeys.current.set(user.id, key);
    const claim = resetGuard.beginLatest();
    try {
      const created = await createLink.mutateAsync({
        kind: "reset",
        userId: user.id,
        idempotencyKey: key,
      });
      resetKeys.current.delete(user.id);
      if (!claim.current()) return;
      setDialog({
        type: "link-ready",
        focus: `person:${user.id}`,
        link: {
          kind: "reset",
          username: user.username,
          url: linkAddress(window.location.origin, created.path),
        },
      });
    } catch (err) {
      if (isApiError(err) && (err.status === 0 || err.status >= 500)) {
        // Keep the same key so a retry replaces the link instead of making a second one.
      } else {
        resetKeys.current.delete(user.id);
      }
      if (!claim.current()) return;
      toast({
        title: "Could not create the reset link",
        description: errorMessage(err, "Failed to create the reset link."),
        variant: "danger",
      });
    } finally {
      if (claim.current()) createLink.reset();
      claim.end();
      resetting.current.delete(user.id);
    }
  };

  const turnOn = async (user: AdminUser) => {
    try {
      await updateUser.mutateAsync({ id: user.id, patch: { disabled: false } });
      toast({ title: `Turned on ${user.username}`, description: "They can sign in again." });
    } catch (err) {
      toast({
        title: "Could not turn on the account",
        description: errorMessage(err, "Failed to turn on the account."),
        variant: "danger",
      });
    }
  };

  const personDialog = (type: "edit" | "role" | "password" | "keys" | "turn-off" | "open-tasks") => {
    if (!dialog || dialog.type !== type) return null;
    return dialog.user;
  };

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-baseline gap-2 text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
            <span>People</span>
            {hasRoster && (
              <span className="text-xs font-normal tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                {countText}
              </span>
            )}
          </h1>
          {showsAdminScope(role) && (
            <p className="mt-1 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
              You can manage members. Only the owner can manage admins.
            </p>
          )}
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-2 sm:flex sm:items-center">
          <Button
            ref={createLinkButtonRef}
            variant="secondary"
            disabled={!hasRoster}
            onClick={() => setDialog({ type: "create-link", focus: "create-link" })}
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Create link</span>
          </Button>
          <Button
            ref={addButtonRef}
            variant="primary"
            disabled={!hasRoster}
            onClick={() => setDialog({ type: "add", focus: "add" })}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add person</span>
          </Button>
        </div>
      </div>

      {failed ? (
        <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-danger">Could not load people.</p>
              <p className="mt-0.5 text-xs text-ink-secondary">Check your connection and try again.</p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              loading={usersQuery.isFetching}
              onClick={() => void usersQuery.refetch()}
            >
              Try again
            </Button>
          </div>
        </section>
      ) : !hasRoster ? (
        showColdSpinner ? (
          <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
            <div className="flex items-center gap-2 text-sm text-ink-secondary">
              <Spinner size="sm" />
              <span>Loading people…</span>
            </div>
          </section>
        ) : null
      ) : (
        <>
          {openLinks.length > 0 && <OpenLinksSection links={openLinks} usernames={usernames} />}
          <PeopleRoster
            users={people}
            actorRole={role as UserRole | null}
            actorId={actorId}
            keyCounts={keyCounts}
            handlers={{
              onEdit: (user) => setDialog({ type: "edit", user, focus: `person:${user.id}` }),
              onRole: (user) => setDialog({ type: "role", user, focus: `person:${user.id}` }),
              onPassword: (user) => setDialog({ type: "password", user, focus: `person:${user.id}` }),
              onResetLink: (user) => void resetLink(user),
              onKeys: (user) => setDialog({ type: "keys", user, focus: `person:${user.id}` }),
              onTurnOff: (user) => setDialog({ type: "turn-off", user, focus: `person:${user.id}` }),
              onTurnOn: (user) => void turnOn(user),
              onOpenTasks: (user) => setDialog({ type: "open-tasks", user, focus: `person:${user.id}` }),
            }}
            highlightedId={highlightedId}
            onCreateLink={() => setDialog({ type: "create-link", focus: "create-link" })}
            onAdd={() => setDialog({ type: "add", focus: "add" })}
          />
        </>
      )}

      <AddPersonDialog
        open={dialog?.type === "add"}
        onOpenChange={(open) => !open && closeDialog()}
        actorRole={role}
        onAdded={(user) => {
          setDialog(null);
          setHighlightedId(user.id);
        }}
      />
      <CreateLinkDialog
        open={dialog?.type === "create-link"}
        onOpenChange={(open) => !open && closeDialog()}
        actorRole={role}
        onCreated={(ready) =>
          setDialog({
            type: "link-ready",
            focus: "create-link",
            link: { kind: "invite", role: ready.role, url: ready.url },
          })
        }
      />
      <LinkReadyDialog link={dialog?.type === "link-ready" ? dialog.link : null} onClose={closeDialog} />
      <EditPersonDialog user={personDialog("edit")} onClose={closeDialog} />
      <RoleDialog user={personDialog("role")} onClose={closeDialog} />
      <SetPasswordDialog user={personDialog("password")} onClose={closeDialog} />
      <PersonKeysDialog
        user={personDialog("keys")}
        tokens={allTokensQuery.data}
        loading={allTokensQuery.isLoading}
        failed={allTokensQuery.isError}
        retrying={allTokensQuery.isFetching}
        onRetry={() => void allTokensQuery.refetch()}
        onClose={closeDialog}
      />
      <TurnOffDialog
        user={personDialog("turn-off")}
        onClose={closeDialog}
        onTurnedOff={(user) => setDialog({ type: "open-tasks", user, focus: `person:${user.id}` })}
      />
      <OpenTasksDialog user={personDialog("open-tasks")} onClose={closeDialog} />
    </div>
  );
}
