import type {
  ActivityFeedEntry,
  ActivityFeedResult,
  ActivityQuery,
  ActivityUnseenCounts,
  AgentChangeEntry,
  AgentChangesResult,
  AgentFieldChange,
  AgentSeenInput,
  ApiTokenRecord,
  BatchUndoResult,
  Board,
  BoardCardsOptions,
  BoardPatch,
  BoardProperty,
  BoardStage,
  BoardWithCounts,
  BulkPatch,
  CalendarTask,
  ChangeEvent,
  CompleteOptions,
  CompleteResult,
  ActivityFeedQuery as CoreActivityFeedQuery,
  BoardCards as CoreBoardCards,
  Task as CoreTask,
  DefaultStage,
  DeleteStageOptions,
  DeleteStageResult,
  DuplicateTaskResult,
  HomeQuestion,
  HomeTaskGroups,
  Label,
  LabelPatch,
  NewBoardInput,
  NewLabelInput,
  NewPropertyInput,
  NewStageInput,
  NewTask,
  PropertyOption,
  PropertyPatch,
  PropertyType,
  PropertyValue,
  ReminderEvent,
  RestoreResult,
  Settings,
  SettingsPatch,
  StagePatch,
  TaskActivityEntry,
  TaskAssigneeRef,
  TaskBreadcrumbItem,
  TaskBulkResult,
  TaskCard,
  TaskComment,
  TaskDependencyRef,
  TaskFilters,
  TaskListResult,
  TaskMentionRef,
  TaskMove,
  TaskPatch,
  TaskTreeNode,
  TrashItem,
  TrashType,
  User,
} from "@taskboard/core";

/** The server task shape, exactly as @taskboard/core defines it. */
export type Task = CoreTask;

export type BoardListQuery = { includeArchived?: boolean };
export type TaskQuery = TaskFilters & { limit?: number; offset?: number };
export type BoardCardsQuery = BoardCardsOptions;
export type ActivityListQuery = Omit<ActivityQuery, "limit"> & { limit?: number };
export type ActivityFeedQuery = CoreActivityFeedQuery;
export type AgentPromptResult = { prompt: string };
export type ReminderConfirmResult = { confirmed: string[] };
export type AssignmentSeenResult = { seen: string[] };
export type CalendarQuery = { from: string; to: string; assigneeId?: string | string[] };
export type HomeQuery = { asOf?: string };
export type TrashQuery = { type?: TrashType; limit?: number; offset?: number };
export type CommentPageQuery = { limit?: number; offset?: number };
export type TokenListQuery = { includeRevoked?: boolean; all?: boolean };

export type TaskReorderInput = {
  ids: string[];
  parentTaskId?: string | null;
  stageId?: string | null;
};
export type CommentUpdateExpected = { body: string };
export type CommentPatch = { body: string; expected?: CommentUpdateExpected };
export type CommentUpdateInput = CommentPatch;
export type TaskReopenInput = { ids?: string[]; undoCompletion?: boolean };
export type TaskBulkInput = BulkPatch & { ids: string[]; dryRun?: boolean };
export type StageDeleteInput = DeleteStageOptions;

export type TokenCreateInput = { name: string };
export type CreateTokenResponse = { token: string; record: ApiTokenRecord };
export type ListedApiToken = ApiTokenRecord & { username: string };
/** The signed-in person: `role` is theirs in the workspace they work in, `serverRole` on the server. */
export type SignedInUser = User & { serverRole: User["role"] };
export type LoginResponse = { user: SignedInUser };
export type SetupStatus = { needed: boolean };
export type SetupAccountInput = {
  code: string;
  username: string;
  email: string;
  password: string;
  timezone?: string;
  /** Name of the first workspace; "Workspace" without it. */
  workspaceName?: string;
};
export type UsernameChangeInput = { current: string; username: string };
export type EmailChangeInput = { current: string; email: string };
export type UserRole = User["role"];
export type PublicUser = { id: string; username: string; disabled: boolean };
/** Somebody who left the workspace with open tasks; listed so these can be found and reassigned. */
export type FormerUser = PublicUser & { former: true; openTasks: number };
export type AdminUser = PublicUser & {
  email: string;
  /** The role in the workspace. */
  role: UserRole;
  disabledAt: string | null;
  createdAt: string;
  /** This and `serverRole` are only there for who manages accounts on the server. */
  lastActivityAt?: string | null;
  serverRole?: UserRole;
  /** Only in the admin answer of GET /users: open live tasks assigned to this person. */
  openTasks?: number;
};
export type UserListItem = PublicUser | FormerUser | AdminUser;
export type CreateUserInput = { username: string; email: string; password: string; role: UserRole };
export type UpdateUserInput = {
  role?: UserRole;
  serverRole?: UserRole;
  disabled?: boolean;
  username?: string;
  email?: string;
};
export type UserLink = {
  id: string;
  kind: "invite" | "reset";
  role: UserRole | null;
  userId: string | null;
  createdByUserId: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
};
export type CreateUserLinkInput = { kind: "invite"; role: UserRole } | { kind: "reset"; userId: string };
export type CreatedUserLink = { link: UserLink; path: string };
export type InspectedLink =
  { kind: "invite"; workspaceName: string; role: UserRole } | { kind: "reset"; username: string };
export type AcceptLinkInput = {
  token: string;
  password: string;
  username?: string;
  email?: string;
  timezone?: string;
};
export type MeResponse = {
  user: SignedInUser | null;
  token: (Pick<ApiTokenRecord, "id" | "name" | "prefix"> & { userId?: string }) | null;
};
export type TrashListResult = { items: TrashItem[]; total: number };
export type CommentListResult = { comments: TaskComment[]; total: number };

export type BoardCreated = Board & { stages: BoardStage[] };
export type BoardDetail = Board & { properties: BoardProperty[] };
export type BoardListResult = BoardWithCounts[];

/**
 * Card tasks as existing callers type them: the server omits `notes` and adds `hasNotes`, but the
 * optional flag and retained `notes` type keep older UI code that reads `task.notes ?? ""` working.
 */
export type BoardCardTask = Task & { hasNotes?: boolean };
export type BoardCards = Omit<CoreBoardCards, "columns"> & {
  columns: Array<Omit<CoreBoardCards["columns"][number], "tasks"> & { tasks: BoardCardTask[] }>;
};

/** Synthetic event emitted when an SSE stream (re)opens after the first connection. */
export type ResyncEvent = { type: "resync" };
export type TaskboardEvent = (ChangeEvent | ReminderEvent | ResyncEvent) & {
  /** Client id (X-Taskboard-Client) of the request that caused the event, when present. */
  origin?: string;
};
export type SubscribeStatus = "open" | "reconnecting" | "closed";
export type SubscribeOptions = { onStatus?: (status: SubscribeStatus) => void };

export type {
  ActivityFeedEntry,
  ActivityFeedResult,
  ActivityUnseenCounts,
  AgentChangeEntry,
  AgentChangesResult,
  AgentFieldChange,
  AgentSeenInput,
  ApiTokenRecord,
  BatchUndoResult,
  Board,
  BoardPatch,
  BoardProperty,
  BoardStage,
  CalendarTask,
  CompleteOptions,
  CompleteResult,
  DefaultStage,
  DeleteStageOptions,
  DeleteStageResult,
  DuplicateTaskResult,
  HomeQuestion,
  HomeTaskGroups,
  Label,
  LabelPatch,
  NewBoardInput,
  NewLabelInput,
  NewPropertyInput,
  NewStageInput,
  NewTask,
  PropertyOption,
  PropertyPatch,
  PropertyType,
  PropertyValue,
  ReminderEvent,
  RestoreResult,
  Settings,
  SettingsPatch,
  StagePatch,
  Task as CoreTask,
  TaskActivityEntry,
  TaskAssigneeRef,
  TaskBreadcrumbItem,
  TaskBulkResult,
  TaskCard,
  TaskComment,
  TaskDependencyRef,
  TaskListResult,
  TaskMentionRef,
  TaskMove,
  TaskPatch,
  TaskTreeNode,
  TrashItem,
  User,
};
