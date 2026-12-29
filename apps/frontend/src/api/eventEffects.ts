import { queryKeys } from "./keys";

export type EventQueryPlan = {
  keys: ReadonlyArray<readonly unknown[]>;
  /** Board detail queries (`["board", id]`) to refresh. */
  boardDetailIds?: readonly string[];
  allBoardDetails?: boolean;
  /** Board card lists (`["board", id, "cards"]`) to refresh. */
  boardCards?: boolean;
};

/**
 * Account events only touch the account directory and this account's own data. They must not
 * refresh boards, tasks, activity or the trash.
 */
export function accountEventQueryKeys(entity: string): readonly (readonly unknown[])[] | null {
  if (entity === "user") {
    return [queryKeys.users, queryKeys.userLinks, queryKeys.auth, queryKeys.tokens];
  }
  if (entity === "user_link") return [queryKeys.users, queryKeys.userLinks];
  if (entity === "token") return [queryKeys.tokens];
  return null;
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
