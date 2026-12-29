import type {
  ActivityListQuery,
  BoardCardsQuery,
  BoardListQuery,
  CalendarQuery,
  CommentPageQuery,
  HomeQuery,
  TaskQuery,
  TrashQuery,
} from "@taskboard/client";

/**
 * Keys inside one query client. Every workspace has a client of its own (`scope.ts`), so the keys of a
 * workspace's data don't name it; `auth`, `setup` and the ones at the end live in the client beside them.
 */
export const queryKeys = {
  auth: ["auth", "me"] as const,
  setup: ["auth", "setup"] as const,
  boards: (query?: BoardListQuery) => (query ? (["boards", query] as const) : (["boards"] as const)),
  board: (id: string) => ["board", id] as const,
  boardCards: (id: string, query?: BoardCardsQuery) =>
    query ? (["board", id, "cards", query] as const) : (["board", id, "cards"] as const),
  stages: (boardId: string) => ["board", boardId, "stages"] as const,
  labels: (boardId: string) => ["board", boardId, "labels"] as const,
  properties: (boardId: string) => ["board", boardId, "properties"] as const,
  tasks: (query?: TaskQuery) => (query ? (["tasks", query] as const) : (["tasks"] as const)),
  /** Every open task of one person, in the shape of a list; `all` keeps it apart from a single page. */
  openTasksOf: (userId: string) =>
    ["tasks", { assigneeId: userId, status: "open" } satisfies TaskQuery, "all"] as const,
  task: (idOrKey: string) => ["task", idOrKey] as const,
  taskSubtasks: (idOrKey: string) => ["task", idOrKey, "subtasks"] as const,
  taskTree: (idOrKey: string) => ["task", idOrKey, "tree"] as const,
  taskBreadcrumb: (idOrKey: string) => ["task", idOrKey, "breadcrumb"] as const,
  taskComments: (idOrKey: string, query?: CommentPageQuery) =>
    query ? (["task", idOrKey, "comments", query] as const) : (["task", idOrKey, "comments"] as const),
  activity: (query?: ActivityListQuery) => (query ? (["activity", query] as const) : (["activity"] as const)),
  activityFeed: (filter: { actor?: string; board?: string }) =>
    ["activity", "feed", filter.actor ?? "", filter.board ?? ""] as const,
  activityUnseen: ["activity", "unseen"] as const,
  home: (query?: HomeQuery) => (query ? (["home", query] as const) : (["home"] as const)),
  agentChanges: ["agent-changes"] as const,
  calendar: (query?: CalendarQuery) => (query ? (["calendar", query] as const) : (["calendar"] as const)),
  trash: (query?: TrashQuery) => (query ? (["trash", query] as const) : (["trash"] as const)),
  settings: ["settings"] as const,
  tokens: ["tokens"] as const,
  tokensAll: ["tokens", "all"] as const,
  users: ["users"] as const,
  invites: ["invites"] as const,
  // Beside the session, in the client that belongs to no workspace.
  ownSettings: ["own-settings"] as const,
  accounts: ["server", "accounts"] as const,
  resetLinks: ["server", "reset-links"] as const,
  serverWorkspaces: ["server", "workspaces"] as const,
  ownerCandidates: (workspaceId: string) => ["server", "owner-candidates", workspaceId] as const,
};
