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
  OwnSettings,
  OwnSettingsPatch,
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
  TaskAttachment,
  TaskBreadcrumbItem,
  TaskBulkResult,
  TaskCard,
  TaskComment,
  TaskDependencyRef,
  TaskFile,
  TaskFilters,
  TaskListResult,
  TaskMentionRef,
  TaskMove,
  TaskPatch,
  TaskTreeNode,
  TrashItem,
  TrashType,
  UploadedFile,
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
/** The account that is signed in. Its role in a workspace comes with the workspace. */
export type SignedInUser = {
  id: string;
  username: string;
  email: string;
  serverRole: UserRole;
  createdAt: string;
};
/** A workspace somebody is in, with their role there. */
export type Workspace = {
  id: string;
  /** Its address: `/<slug>` in the web app. */
  slug: string;
  /** Addresses it had before, which stay its own. */
  formerSlugs: string[];
  name: string;
  /** When it was archived; nobody can work in it until its owner brings it back. */
  archivedAt: string | null;
  createdAt: string;
  role: UserRole;
  /** Whom to ask, for example to bring an archived one back. */
  owner: { id: string; username: string };
};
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
export type FormerUser = PublicUser & {
  former: true;
  /** Only for the workspace's owner and admins. */
  openTasks?: number;
};
export type AdminUser = PublicUser & {
  email: string;
  /** The role in the workspace. */
  role: UserRole;
  disabledAt: string | null;
  joinedAt: string;
  /** These three are only there for who manages accounts on the server. */
  createdAt?: string;
  lastActivityAt?: string | null;
  serverRole?: UserRole;
  /** Only in the admin answer of GET /users: open live tasks assigned to this person. */
  openTasks?: number;
};
export type UserListItem = PublicUser | FormerUser | AdminUser;
/** An account as the server's owner and admins see it, whatever workspaces it is in. */
export type Account = {
  id: string;
  username: string;
  email: string;
  serverRole: UserRole;
  disabled: boolean;
  disabledAt: string | null;
  createdAt: string;
  lastActivityAt: string | null;
};
export type CreateAccountInput = {
  username: string;
  email: string;
  password: string;
  /** Their role on the server; a member without it. */
  serverRole?: UserRole;
  /** Address or id of a workspace to put the person in, with their role there. */
  workspace?: string;
  role?: UserRole;
};
export type UpdateAccountInput = {
  serverRole?: UserRole;
  disabled?: boolean;
  username?: string;
  email?: string;
};
type OpenLink = {
  id: string;
  createdByUserId: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
};
/** A link into a workspace. */
export type Invite = OpenLink & { role: UserRole };
/** A link to set a new password. */
export type ResetLink = OpenLink & { userId: string };
/** A new link; `path` holds its secret, which is shown only this once. */
export type Created<Link> = { link: Link; path: string };
/** A workspace as the server's owner and admins see it, without anything from inside. */
/** Who could own a workspace. `member` is false for accounts outside it, offered when nobody else is in it. */
export type OwnerCandidate = Pick<PublicUser, "id" | "username"> & { member: boolean };
export type ServerWorkspace = Omit<Workspace, "role" | "owner"> & { owner: PublicUser };
export type CreateWorkspaceInput = {
  name: string;
  slug: string;
  /** Who owns it, when that is not whoever creates it. */
  ownerId?: string;
};
export type InspectedLink =
  | {
      kind: "invite";
      workspaceId: string;
      workspaceName: string;
      /** Nobody can join it until its owner brings it back; the link stays open. */
      archived: boolean;
      role: UserRole;
    }
  | { kind: "reset"; username: string };
export type AcceptLinkInput = {
  token: string;
  password: string;
  username?: string;
  email?: string;
  timezone?: string;
};
/** Who asks, and the workspaces they are in, by when they joined; for a key only the one it is for. */
export type MeResponse = {
  user: SignedInUser | null;
  token: (Pick<ApiTokenRecord, "id" | "name" | "prefix"> & { userId?: string }) | null;
  workspaces: Workspace[];
  /** Whether files can be uploaded, and how large one may be in bytes; null for no limit. */
  /** `enabled` for new files; `canOpen` when those that are there can be read, which may be so without it. */
  files?: { enabled: boolean; maxBytes: number | null; canOpen: boolean };
};
/** A file that is read while it is sent. A `fetch` that keeps to `Content-Length` sends its size along. */
export type StreamedFile = { stream: ReadableStream<Uint8Array>; size?: number; name?: string };
export type OpenedFile = {
  name: string;
  /** In bytes; null when something in between did not pass it on. */
  size: number | null;
  /** Of the contents, in hex, to check them with. */
  sha256: string | null;
  body: ReadableStream<Uint8Array>;
};
export type UploadOptions = {
  /** What the file is called; a `File` knows it itself. */
  name?: string;
  /** False for a file that a text will link to; true, the default, attaches it to the task. */
  attach?: boolean;
  /** The same key again gives the same file, also when the first answer was lost. */
  idempotencyKey?: string;
  onProgress?: (sent: number, total: number) => void;
  /** Cancels the upload, which then leaves nothing on the server. */
  signal?: AbortSignal;
};
/** Signing in, setup, links and changes to one's own account all answer who is signed in now. */
export type LoginResponse = MeResponse;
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
  OwnSettings,
  OwnSettingsPatch,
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
  TaskAttachment,
  TaskBreadcrumbItem,
  TaskBulkResult,
  TaskCard,
  TaskComment,
  TaskDependencyRef,
  TaskFile,
  TaskListResult,
  TaskMentionRef,
  TaskMove,
  TaskPatch,
  TaskTreeNode,
  TrashItem,
  UploadedFile,
  User,
};
