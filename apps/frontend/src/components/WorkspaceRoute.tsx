import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import type { Workspace } from "@taskboard/client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { queryClient } from "../api/client";
import { queryKeys } from "../api/keys";
import type { Me } from "../api/me";
import { openScope, type WorkspaceScope } from "../api/scope";
import {
  type Place,
  readLastWorkspace,
  rememberWorkspace,
  resolvePlace,
  startWorkspace,
  underNewAddress,
} from "../lib/places";
import {
  forgetTexts,
  keepTypedTexts,
  rememberLeftBehind,
  rememberNames,
  unsavedTexts,
} from "../lib/unsavedTexts";
import { useSession } from "../lib/useSession";
import { WorkspaceProvider } from "../lib/workspace";
import { ArchivedWorkspacePage } from "../routes/ArchivedWorkspacePage";
import { WorkspaceNotFoundPage } from "../routes/WorkspaceNotFoundPage";
import { ToastScope, ToastStore, useAccountToast } from "../ui";
import { AccessLostDialog } from "./AccessLostDialog";
import { AppShell } from "./AppShell";
import { LeftBehindTexts, ReturnedTexts } from "./LeftBehindTexts";
import { SessionWait } from "./MinimalShell";
import { useBringBack } from "./settings/workspaces/useBringBack";
import { ResumeComments } from "./task-pane/useSendComments";

type Shown = { workspace: Workspace; scope: WorkspaceScope };

/**
 * Everything below `/<workspace>`. The address says which workspace a tab shows and nothing else does, so
 * two tabs can show two of them. A workspace the person may not see looks like one that is not there.
 */
export function WorkspaceRoute() {
  const { workspaceSlug } = useParams({ from: "/$workspaceSlug" });
  const session = useSession();
  const { me, account } = session;
  /** What this tab shows, kept while its last page is still up although the workspace is out of reach. */
  const [shown, setShown] = useState<Shown | null>(null);
  const mine = shown && shown.scope.account === account ? shown : null;
  const place = me ? resolvePlace(me.workspaces, workspaceSlug, mine?.workspace ?? null) : null;
  const next = useShown(place, mine, account);

  const isMoving = place?.kind === "moved";
  useEffect(() => {
    // Until the address has followed, what was shown is still found by the old one.
    if (isMoving) return;
    if (next && (next.scope !== shown?.scope || next.workspace !== shown.workspace)) setShown(next);
  }, [next, shown, isMoving]);

  if (session.state !== "ready" || !me || !account || !place) {
    return (
      <SessionWait
        state={session.state === "unreachable" ? "unreachable" : "waiting"}
        retry={session.retry}
        retrying={session.retrying}
      />
    );
  }

  if (place.kind === "unknown") return <UnknownWorkspace key={workspaceSlug} me={me} />;
  if (place.kind === "archived") return <ArchivedWorkspacePage workspace={place.workspace} me={me} />;
  if (!next) return null;
  return <OpenWorkspace key={next.scope.serial} {...next} place={place} me={me} account={account} />;
}

/** The scope that goes with a place: the one on screen, or for another workspace its own. */
function useShown(place: Place | null, mine: Shown | null, account: string | null): Shown | null {
  const id = place && place.kind !== "unknown" && place.kind !== "archived" ? place.workspace.id : null;
  const isLost = place?.kind === "lost";
  const kept = mine && mine.workspace.id === id && (isLost || !mine.scope.lost) ? mine.scope : null;
  const scope = useMemo(
    () => kept ?? (account && id && !isLost ? openScope(account, id) : null),
    [kept, account, id, isLost],
  );
  const workspace = place && place.kind !== "unknown" ? place.workspace : null;
  return useMemo(() => (scope && workspace ? { scope, workspace } : null), [scope, workspace]);
}

const toastStores = new WeakMap<WorkspaceScope, ToastStore>();
/** When a scope was last on screen; what it holds may have changed since, unheard. */
const leftAt = new WeakMap<WorkspaceScope, number>();

const REQUEST_LIMIT_MS = 30_000;

function useToastStore({ scope, workspace }: Shown): ToastStore {
  const { toast } = useAccountToast();
  const navigate = useNavigate();
  const latest = useRef(workspace);
  latest.current = workspace;
  const [store] = useState(() => {
    const existing = toastStores.get(scope);
    if (existing) return existing;
    const created = new ToastStore(() => {
      if (scope.lost) return;
      const { name, slug } = latest.current;
      // Its words would say something about the other workspace, so they wait there.
      toast({
        id: `elsewhere:${scope.key}`,
        title: `Something could not be saved in ${name}`,
        variant: "danger",
        action: {
          label: "Open",
          onClick: () => void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: slug } }),
        },
      });
    });
    toastStores.set(scope, created);
    return created;
  });
  return store;
}

function OpenWorkspace({
  workspace,
  scope,
  place,
  me,
  account,
}: Shown & { place: Place; me: Me; account: string }) {
  const navigate = useNavigate();
  const store = useToastStore({ workspace, scope });
  const path = useRouterState({ select: (s) => s.location.href });
  const userId = me.user?.id;

  // While it was off screen no event was heard, so everything is asked for again as it is shown.
  useState(() => {
    const left = leftAt.get(scope);
    if (left === undefined) return;
    void scope.qc.invalidateQueries({
      refetchType: "none",
      // Requests on their way at the time answered a little later.
      predicate: ({ state }) => state.dataUpdatedAt <= left + REQUEST_LIMIT_MS,
    });
  });
  useEffect(
    () => () => {
      leftAt.set(scope, Date.now());
    },
    [scope],
  );

  useEffect(() => {
    if (place.kind === "open" && userId) rememberWorkspace(userId, workspace.id);
  }, [place.kind, userId, workspace.id]);

  useEffect(() => {
    if (place.kind !== "moved") return;
    void navigate({ href: underNewAddress(path, place.workspace.slug), replace: true });
  }, [place, path, navigate]);

  useEffect(() => rememberNames(account, me.workspaces), [account, me.workspaces]);

  return (
    <WorkspaceProvider workspace={workspace} scope={scope}>
      <ToastScope store={store}>
        <AppShell lost={place.kind === "lost"} />
        {place.kind === "lost" ? (
          <LostWorkspace scope={scope} workspace={workspace} reason={place.reason} me={me} />
        ) : (
          <>
            <ResumeComments />
            <ReturnedTexts scope={scope.key} name={workspace.name} />
            <LeftBehindTexts account={account} me={me} />
          </>
        )}
      </ToastScope>
    </WorkspaceProvider>
  );
}

/** Leaves a workspace the person lost, at once or after they have seen what they had not saved there. */
export function LostWorkspace({
  scope,
  workspace,
  reason,
  me,
}: Shown & { reason: "removed" | "archived"; me: Me }) {
  const navigate = useNavigate();
  const { toast } = useAccountToast();
  const { bringBack } = useBringBack();
  const [texts] = useState(() => {
    // Leaving on purpose came with a warning about them.
    if (scope.leaving === "left") return [];
    keepTypedTexts(scope);
    const unsaved = unsavedTexts(scope.key);
    // Whoever closes the page here instead of leaving sees them again when they get back in.
    rememberLeftBehind(scope.key, unsaved);
    return unsaved;
  });
  const next = startWorkspace(me.workspaces, readLastWorkspace(me.user?.id));
  const { name } = workspace;

  const leave = () => {
    forgetTexts(scope.key);
    if (next) {
      void navigate({
        to: "/$workspaceSlug",
        params: { workspaceSlug: next.slug },
        search: {},
        replace: true,
      });
    } else {
      void navigate({ to: "/", search: {}, replace: true });
    }
  };

  const say = () => {
    if (scope.leaving === "left") return toast({ title: `Left ${name}` });
    if (scope.leaving !== "archived") {
      return toast({
        title: reason === "archived" ? `${name} was archived` : `You were removed from ${name}`,
      });
    }
    return toast({
      title: `Archived ${name}`,
      duration: 8000,
      action: {
        label: "Bring back",
        onClick: () => void bringBack(workspace),
      },
    });
  };

  const isEmpty = texts.length === 0;
  const latest = useRef({ leave, say });
  latest.current = { leave, say };
  const gone = useRef(false);
  useLayoutEffect(() => {
    if (!isEmpty || gone.current) return;
    gone.current = true;
    latest.current.say();
    latest.current.leave();
  }, [isEmpty]);

  if (isEmpty) return null;
  return (
    <AccessLostDialog
      name={name}
      reason={reason}
      texts={texts}
      leaveLabel={next ? `Go to ${next.name}` : "Continue"}
      onLeave={leave}
    />
  );
}

/** Asks once more before saying so: the person may have joined it in another tab a moment ago. */
function UnknownWorkspace({ me }: { me: Me }) {
  const [isSure, setSure] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void queryClient.refetchQueries({ queryKey: queryKeys.auth }).finally(() => {
      if (!cancelled) setSure(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  if (!isSure) return <SessionWait state="waiting" retry={() => {}} retrying={false} />;
  return <WorkspaceNotFoundPage me={me} />;
}
