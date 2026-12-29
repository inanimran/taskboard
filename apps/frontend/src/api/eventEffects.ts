import { queryClient } from "./client";
import { queryKeys } from "./keys";
import { openScopes } from "./scope";

export type EventQueryPlan = {
  keys: ReadonlyArray<readonly unknown[]>;
  /** Board detail queries (`["board", id]`) to refresh. */
  boardDetailIds?: readonly string[];
  allBoardDetails?: boolean;
  /** Board card lists (`["board", id, "cards"]`) to refresh. */
  boardCards?: boolean;
};

/** What an account event refreshes: in the workspace on screen, and beside the session. */
export type AccountEventPlan = {
  workspace: readonly (readonly unknown[])[];
  account: readonly (readonly unknown[])[];
};

/**
 * Account events only touch the account directory and this account's own data. They must not
 * refresh boards, tasks, activity or the trash. `isMe` is whether the event is about oneself.
 */
export function accountEventPlan(entity: string, isMe: boolean): AccountEventPlan | null {
  if (entity === "user") {
    return {
      workspace: [queryKeys.users, queryKeys.invites, queryKeys.tokens],
      account: [
        ...(isMe ? [queryKeys.auth] : []),
        queryKeys.accounts,
        queryKeys.resetLinks,
        queryKeys.serverWorkspaces,
      ],
    };
  }
  // A person's own place in a workspace, or its name or address: the session says which it shows now.
  if (entity === "workspace") {
    return { workspace: [], account: [queryKeys.auth, queryKeys.serverWorkspaces] };
  }
  if (entity === "user_link") return { workspace: [queryKeys.invites], account: [queryKeys.resetLinks] };
  if (entity === "token") return { workspace: [queryKeys.tokens], account: [] };
  return null;
}

/** A user change that can alter names or who can be assigned refreshes task views too. */
export function userEventQueryKeys(action: string): readonly (readonly unknown[])[] | null {
  if (action !== "updated") return null;
  return [
    queryKeys.home(),
    queryKeys.tasks(),
    queryKeys.calendar(),
    queryKeys.activityUnseen,
    ["board"],
    ["task"],
  ];
}

/**
 * Refreshes in the tab that changed an account what the event refreshes in the others; it ignores its own.
 * `onTasks` is for changes that show on tasks: a name, a role, or turning somebody on or off.
 */
export function refreshAfterUserChange({ onTasks }: { onTasks: boolean }): void {
  const plan = accountEventPlan("user", true);
  for (const queryKey of plan?.account ?? []) void queryClient.invalidateQueries({ queryKey });
  const keys = [...(plan?.workspace ?? []), ...(onTasks ? (userEventQueryKeys("updated") ?? []) : [])];
  // An account shows in every workspace it is in; those that are not on screen only turn stale.
  for (const { qc } of openScopes()) {
    for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
  }
}

/** "Got it" and opening a task only touch Home and the sidebar count, never boards. */
export function taskAttentionQueryKeys(action: string): readonly (readonly unknown[])[] | null {
  if (action !== "reminder_confirmed" && action !== "assignment_seen") return null;
  return [queryKeys.home(), queryKeys.activityUnseen];
}

/** What a personal/shared setting event refreshes. */
export function settingEventPlan(id: string, action: string): EventQueryPlan | null {
  if (id === "agentSeenAt") {
    return {
      keys: [queryKeys.settings, queryKeys.agentChanges, queryKeys.activityUnseen],
      boardCards: true,
    };
  }
  if (id === "shared") {
    return {
      keys: [
        queryKeys.activityUnseen,
        queryKeys.settings,
        queryKeys.agentChanges,
        queryKeys.home(),
        queryKeys.tasks(),
        queryKeys.calendar(),
        ["board"],
      ],
    };
  }
  if (id !== "personal") return null;
  if (action === "timeFormat") return { keys: [queryKeys.settings] };
  if (action === "defaultBoard") {
    return { keys: [queryKeys.settings, queryKeys.boards()], allBoardDetails: true };
  }
  // Time zone changes move day boundaries and due counts.
  return {
    keys: [queryKeys.settings, queryKeys.boards(), queryKeys.home(), queryKeys.calendar(), queryKeys.tasks()],
    boardCards: true,
  };
}

/** Board changes that can change which active board is the caller's effective default. */
export function boardEventChangesDefault(action: string): boolean {
  return (
    action === "created" ||
    action === "archived" ||
    action === "unarchived" ||
    action === "deleted" ||
    action === "restored" ||
    action === "reordered"
  );
}

/** What a personal board event (star or default) refreshes. */
export function boardEventPlan(id: string, action: string): EventQueryPlan | null {
  if (action === "starred" || action === "unstarred") {
    return { keys: [queryKeys.boards()], boardDetailIds: [id] };
  }
  if (action === "default") {
    return { keys: [queryKeys.boards(), queryKeys.settings], allBoardDetails: true };
  }
  return null;
}
