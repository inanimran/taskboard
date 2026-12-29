import type {
  AcceptLinkInput,
  Account,
  ActivityFeedQuery,
  ActivityFeedResult,
  ActivityListQuery,
  ActivityUnseenCounts,
  AdminUser,
  AgentChangesResult,
  AgentPromptResult,
  AgentSeenInput,
  ApiTokenRecord,
  AssignmentSeenResult,
  BatchUndoResult,
  Board,
  BoardCards,
  BoardCardsQuery,
  BoardCreated,
  BoardDetail,
  BoardListQuery,
  BoardListResult,
  BoardPatch,
  BoardProperty,
  BoardStage,
  CalendarQuery,
  CalendarTask,
  CommentListResult,
  CommentPageQuery,
  CommentPatch,
  CommentUpdateExpected,
  CommentUpdateInput,
  CompleteOptions,
  CompleteResult,
  CreateAccountInput,
  Created,
  CreateTokenResponse,
  CreateWorkspaceInput,
  DeleteStageResult,
  DuplicateTaskResult,
  EmailChangeInput,
  HomeQuery,
  HomeTaskGroups,
  InspectedLink,
  Invite,
  Label,
  LabelPatch,
  ListedApiToken,
  LoginResponse,
  MeResponse,
  NewBoardInput,
  NewLabelInput,
  NewPropertyInput,
  NewStageInput,
  NewTask,
  OwnSettings,
  OwnSettingsPatch,
  PropertyPatch,
  PublicUser,
  ReminderConfirmResult,
  ResetLink,
  RestoreResult,
  ServerWorkspace,
  Settings,
  SettingsPatch,
  SetupAccountInput,
  SetupStatus,
  StageDeleteInput,
  StagePatch,
  SubscribeOptions,
  Task,
  TaskActivityEntry,
  TaskBreadcrumbItem,
  TaskBulkInput,
  TaskBulkResult,
  TaskboardEvent,
  TaskComment,
  TaskListResult,
  TaskMove,
  TaskPatch,
  TaskQuery,
  TaskReopenInput,
  TaskReorderInput,
  TaskTreeNode,
  TokenCreateInput,
  TokenListQuery,
  TrashListResult,
  TrashQuery,
  UpdateAccountInput,
  UserListItem,
  UsernameChangeInput,
  UserRole,
  Workspace,
} from "./types";

export type * from "./types";

export type CreateRequestOptions = { idempotencyKey?: string };

export type ClientOptions = {
  /** Server origin, e.g. "http://localhost:4820". The client prefixes "/api/v1". */
  baseUrl: string;
  /** Raw API token (tb_...); sent as Authorization: Bearer. */
  token?: string;
  /** Custom fetch implementation; defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Per-request timeout in milliseconds; defaults to 30000. Set 0 to disable. */
  timeoutMs?: number;
  /** Optional client id sent as X-Taskboard-Client; echoed as `origin` on resulting SSE events. */
  clientId?: string;
};

export class TaskboardApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly task?: Task,
    readonly comment?: TaskComment,
    /** Server base URL for network failures, without any token. */
    readonly url?: string,
  ) {
    super(message);
    this.name = "TaskboardApiError";
  }
}

/**
 * A task or comment PATCH refused because its `expected` text no longer matched. `task` is the
 * current task for task writes; `comment` is the current comment for comment writes.
 */
export class StaleWriteError extends TaskboardApiError {
  override readonly task?: Task;
  override readonly comment?: TaskComment;

  constructor(status: number, message: string, details: unknown, task?: Task, comment?: TaskComment) {
    super(status, "stale_write", message, details, task, comment);
    this.name = "StaleWriteError";
    this.task = task;
    this.comment = comment;
  }
}

function taskFromDetails(details: unknown): Task | undefined {
  if (!details || typeof details !== "object") return undefined;
  const task = (details as { task?: unknown }).task;
  if (!task || typeof task !== "object" || Array.isArray(task)) return undefined;
  return typeof (task as { id?: unknown }).id === "string" ? (task as Task) : undefined;
}

function commentFromDetails(details: unknown): TaskComment | undefined {
  if (!details || typeof details !== "object") return undefined;
  const comment = (details as { comment?: unknown }).comment;
  if (!comment || typeof comment !== "object" || Array.isArray(comment)) return undefined;
  return typeof (comment as { id?: unknown }).id === "string" ? (comment as TaskComment) : undefined;
}

type QueryValue = string | number | boolean | null | undefined;

function buildQuery(query?: object): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query as Record<string, QueryValue>)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

type RequestOptions = { method?: string; body?: unknown; query?: object; idempotencyKey?: string };

/** What a key may call the workspace it is for, so it can start without asking for the address. */
export const OWN_WORKSPACE = "_self";
export type WorkspaceRef = string | (() => string | Promise<string>);
type WorkspaceBase = () => Promise<string>;

const enc = encodeURIComponent;
const DEFAULT_TIMEOUT_MS = 30_000;

export function createClient(options: ClientOptions) {
  let end = options.baseUrl.length;
  while (end > 0 && options.baseUrl[end - 1] === "/") end -= 1;
  const root = options.baseUrl.slice(0, end);
  const api = `${root}/api/v1`;
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const token = options.token;
  const clientId = options.clientId;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const method = opts.method ?? "GET";
    const headers: Record<string, string> = { Accept: "application/json" };
    if (method !== "GET" && method !== "HEAD") headers["X-Taskboard"] = "1";
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.idempotencyKey !== undefined) headers["Idempotency-Key"] = opts.idempotencyKey;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (clientId) headers["X-Taskboard-Client"] = clientId;

    const controller = new AbortController();
    const timer =
      timeoutMs > 0
        ? setTimeout(() => controller.abort(), timeoutMs)
        : (undefined as ReturnType<typeof setTimeout> | undefined);
    try {
      const response = await fetchImpl(`${api}${path}${buildQuery(opts.query)}`, {
        method,
        headers,
        credentials: "include",
        signal: controller.signal,
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });

      if (response.status === 204) return undefined as T;
      const text = await response.text();
      let payload: unknown;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = text;
        }
      }
      if (!response.ok) {
        const error = (
          payload as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined
        )?.error;
        const code = typeof error?.code === "string" ? error.code : "unknown";
        const message =
          typeof error?.message === "string"
            ? error.message
            : `Request failed with status ${response.status}`;
        const details = error?.details;
        if (code === "stale_write") {
          const task = taskFromDetails(details);
          const comment = commentFromDetails(details);
          if (task) throw new StaleWriteError(response.status, message, details, task, comment);
          if (comment) throw new StaleWriteError(response.status, message, details, undefined, comment);
        }
        throw new TaskboardApiError(response.status, code, message, details);
      }
      return payload as T;
    } catch (err) {
      if (err instanceof TaskboardApiError) throw err;
      const message = controller.signal.aborted
        ? `Request timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Network request failed";
      throw new TaskboardApiError(
        0,
        "network",
        message || "Network request failed",
        undefined,
        undefined,
        undefined,
        root,
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Listens to one workspace and starts over by itself. "closed" is final: signed out, or no longer in
   * the workspace, or it is archived; asking who is signed in tells which.
   */
  function subscribeTo(
    base: WorkspaceBase,
    onEvent: (event: TaskboardEvent) => void,
    opts: SubscribeOptions = {},
  ): () => void {
    const onStatus = opts.onStatus;
    const report = (status: "open" | "reconnecting" | "closed") => {
      try {
        onStatus?.(status);
      } catch {
        // Status observers must not break the stream.
      }
    };
    const emitResync = () => {
      try {
        onEvent({ type: "resync" });
      } catch {
        // Event observers must not break the stream.
      }
    };
    const deliver = (data: string) => {
      try {
        onEvent(JSON.parse(data) as TaskboardEvent);
      } catch {
        // Ignore malformed frames; the next change event will trigger a refresh.
      }
    };

    let stopped = false;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let opened = false;
    let failures = 0;
    // The server sends a heartbeat every 25s; silence for ~2.5 intervals means a dead connection.
    const STREAM_SILENCE_MS = 62_500;
    const STREAM_CONNECT_MS = 15_000;

    const scheduleReconnect = () => {
      if (stopped) return;
      if (timer !== undefined) clearTimeout(timer);
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));
      failures += 1;
      report("reconnecting");
      timer = setTimeout(() => {
        timer = undefined;
        void connect();
      }, delay);
    };

    const connect = async () => {
      if (stopped) return;
      const attemptController = new AbortController();
      controller = attemptController;
      const headers: Record<string, string> = { Accept: "text/event-stream" };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (clientId) headers["X-Taskboard-Client"] = clientId;

      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      let reconnectHandled = false;
      const clearAttemptTimers = () => {
        if (connectTimer !== undefined) {
          clearTimeout(connectTimer);
          connectTimer = undefined;
        }
        if (watchdog !== undefined) {
          clearTimeout(watchdog);
          watchdog = undefined;
        }
      };
      const reconnectOnce = () => {
        if (reconnectHandled) return;
        reconnectHandled = true;
        scheduleReconnect();
      };
      const resetWatchdog = () => {
        if (watchdog !== undefined) clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          watchdog = undefined;
          attemptController.abort();
          reconnectOnce();
        }, STREAM_SILENCE_MS);
      };
      connectTimer = setTimeout(() => {
        connectTimer = undefined;
        attemptController.abort();
        reconnectOnce();
      }, STREAM_CONNECT_MS);

      let response: Response;
      try {
        response = await fetchImpl(`${api}${await base()}/events`, {
          method: "GET",
          headers,
          credentials: "include",
          signal: attemptController.signal,
        });
      } catch {
        clearAttemptTimers();
        if (stopped) return;
        reconnectOnce();
        return;
      }
      if (connectTimer !== undefined) {
        clearTimeout(connectTimer);
        connectTimer = undefined;
      }

      if (stopped) {
        clearAttemptTimers();
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancellation failures.
        }
        return;
      }
      if ([401, 404, 409].includes(response.status)) {
        clearAttemptTimers();
        stopped = true;
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancellation failures.
        }
        report("closed");
        return;
      }
      if (!response.ok || !response.body) {
        clearAttemptTimers();
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancellation failures.
        }
        reconnectOnce();
        return;
      }

      failures = 0;
      report("open");
      if (opened) emitResync();
      opened = true;

      try {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let dataLines: string[] = [];
        const dispatch = () => {
          if (!dataLines.length) return;
          const data = dataLines.join("\n");
          dataLines = [];
          deliver(data);
        };
        resetWatchdog();
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) break;
          resetWatchdog();
          buffer += decoder.decode(value, { stream: true });
          let newline = buffer.indexOf("\n");
          while (newline >= 0) {
            let line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.endsWith("\r")) line = line.slice(0, -1);
            if (line === "") {
              dispatch();
            } else if (line.startsWith("data:")) {
              let data = line.slice(5);
              if (data.startsWith(" ")) data = data.slice(1);
              dataLines.push(data);
            }
            newline = buffer.indexOf("\n");
          }
        }
        if (stopped) return;
        reader.releaseLock();
        reconnectOnce();
      } catch {
        if (stopped) return;
        reconnectOnce();
      } finally {
        clearAttemptTimers();
        if (controller === attemptController) controller = null;
      }
    };

    void connect();

    return () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      controller?.abort();
      controller = null;
    };
  }

  /** Everything in one workspace. `ref` is its address or id, also from a function asked every time. */
  function workspace(ref: WorkspaceRef) {
    const base: WorkspaceBase = async () => `/workspaces/${enc(typeof ref === "string" ? ref : await ref())}`;
    const inside = async <Answer>(path: string, opts?: RequestOptions): Promise<Answer> =>
      await request<Answer>(`${await base()}${path}`, opts);

    return {
      get: () => inside<Workspace>(""),
      rename: (name: string) => inside<Workspace>("", { method: "PATCH", body: { name } }),
      archive: () => inside<Workspace>("/archive", { method: "POST" }),
      unarchive: () => inside<Workspace>("/unarchive", { method: "POST" }),
      /** Makes another member the owner; the one so far becomes an admin. */
      handOver: (userId: string) => inside<Workspace>("/owner", { method: "POST", body: { userId } }),
      leave: () => inside<void>("/leave", { method: "POST" }),

      members: {
        list: () => inside<UserListItem[]>("/members"),
        setRole: (id: string, role: UserRole) =>
          inside<AdminUser>(`/members/${enc(id)}`, { method: "PATCH", body: { role } }),
        remove: (id: string) => inside<void>(`/members/${enc(id)}`, { method: "DELETE" }),
      },

      /** Links into the workspace. */
      invites: {
        list: () => inside<Invite[]>("/invites"),
        create: (role: UserRole, options: CreateRequestOptions = {}) =>
          inside<Created<Invite>>("/invites", {
            method: "POST",
            body: { role },
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        revoke: (id: string) => inside<void>(`/invites/${enc(id)}`, { method: "DELETE" }),
      },

      boards: {
        list: (query?: BoardListQuery) => inside<BoardListResult>("/boards", { query }),
        create: (input: NewBoardInput, options: CreateRequestOptions = {}) =>
          inside<BoardCreated>("/boards", {
            method: "POST",
            body: input,
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        get: (id: string) => inside<BoardDetail>(`/boards/${enc(id)}`),
        update: (id: string, patch: BoardPatch) =>
          inside<Board>(`/boards/${enc(id)}`, { method: "PATCH", body: patch }),
        delete: (id: string) => inside<void>(`/boards/${enc(id)}`, { method: "DELETE" }),
        restore: (id: string) => inside<RestoreResult>(`/boards/${enc(id)}/restore`, { method: "POST" }),
        archive: (id: string) => inside<Board>(`/boards/${enc(id)}/archive`, { method: "POST" }),
        unarchive: (id: string) => inside<Board>(`/boards/${enc(id)}/unarchive`, { method: "POST" }),
        setDefault: (id: string) => inside<Board>(`/boards/${enc(id)}/default`, { method: "POST" }),
        star: (id: string, starred: boolean) =>
          inside<Board>(`/boards/${enc(id)}/star`, { method: "POST", body: { starred } }),
        reorder: (ids: string[]) => inside<void>("/boards/reorder", { method: "POST", body: { ids } }),
        cards: (id: string, query?: BoardCardsQuery) =>
          inside<BoardCards>(`/boards/${enc(id)}/cards`, { query }),
      },

      stages: {
        list: (boardId: string) => inside<BoardStage[]>(`/boards/${enc(boardId)}/stages`),
        create: (boardId: string, input: NewStageInput, options: CreateRequestOptions = {}) =>
          inside<BoardStage>(`/boards/${enc(boardId)}/stages`, {
            method: "POST",
            body: input,
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        update: (id: string, patch: StagePatch) =>
          inside<BoardStage>(`/stages/${enc(id)}`, { method: "PATCH", body: patch }),
        delete: (id: string, input?: StageDeleteInput) =>
          inside<DeleteStageResult>(`/stages/${enc(id)}`, { method: "DELETE", body: input ?? {} }),
        restore: (id: string) => inside<RestoreResult>(`/stages/${enc(id)}/restore`, { method: "POST" }),
        reorder: (boardId: string, ids: string[]) =>
          inside<BoardStage[]>(`/boards/${enc(boardId)}/stages/reorder`, {
            method: "POST",
            body: { ids },
          }),
      },

      properties: {
        list: (boardId: string) => inside<BoardProperty[]>(`/boards/${enc(boardId)}/properties`),
        create: (boardId: string, input: NewPropertyInput) =>
          inside<BoardProperty>(`/boards/${enc(boardId)}/properties`, { method: "POST", body: input }),
        update: (id: string, patch: PropertyPatch) =>
          inside<BoardProperty>(`/properties/${enc(id)}`, { method: "PATCH", body: patch }),
        delete: (id: string) => inside<void>(`/properties/${enc(id)}`, { method: "DELETE" }),
        reorder: (boardId: string, ids: string[]) =>
          inside<BoardProperty[]>(`/boards/${enc(boardId)}/properties/reorder`, {
            method: "POST",
            body: { ids },
          }),
      },

      labels: {
        list: (boardId: string) => inside<Label[]>(`/boards/${enc(boardId)}/labels`),
        create: (boardId: string, input: NewLabelInput) =>
          inside<Label>(`/boards/${enc(boardId)}/labels`, { method: "POST", body: input }),
        update: (id: string, patch: LabelPatch) =>
          inside<Label>(`/labels/${enc(id)}`, { method: "PATCH", body: patch }),
        delete: (id: string) => inside<void>(`/labels/${enc(id)}`, { method: "DELETE" }),
      },

      tasks: {
        list: (query?: TaskQuery) => inside<TaskListResult>("/tasks", { query }),
        agentPrompt: (idOrKey: string) => inside<AgentPromptResult>(`/tasks/${enc(idOrKey)}/agent-prompt`),
        create: (input: NewTask, options: CreateRequestOptions = {}) =>
          inside<Task>("/tasks", {
            method: "POST",
            body: input,
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        get: (idOrKey: string) => inside<Task>(`/tasks/${enc(idOrKey)}`),
        update: (idOrKey: string, patch: TaskPatch) =>
          inside<Task>(`/tasks/${enc(idOrKey)}`, { method: "PATCH", body: patch }),
        delete: (idOrKey: string) => inside<void>(`/tasks/${enc(idOrKey)}`, { method: "DELETE" }),
        move: (idOrKey: string, move: TaskMove) =>
          inside<Task>(`/tasks/${enc(idOrKey)}/move`, { method: "POST", body: move }),
        moveToDay: (idOrKey: string, day: string) =>
          inside<Task>(`/tasks/${enc(idOrKey)}/move-to-day`, { method: "POST", body: { day } }),
        setLabels: (idOrKey: string, labelIds: string[]) =>
          inside<Task>(`/tasks/${enc(idOrKey)}/labels`, { method: "PUT", body: { labelIds } }),
        subtasks: (idOrKey: string) => inside<Task[]>(`/tasks/${enc(idOrKey)}/subtasks`),
        tree: (idOrKey: string) => inside<TaskTreeNode[]>(`/tasks/${enc(idOrKey)}/tree`),
        breadcrumb: (idOrKey: string) => inside<TaskBreadcrumbItem[]>(`/tasks/${enc(idOrKey)}/breadcrumb`),
        complete: (idOrKey: string, opts: CompleteOptions = {}) =>
          inside<CompleteResult>(`/tasks/${enc(idOrKey)}/complete`, { method: "POST", body: opts }),
        reopen: (idOrKey: string, opts: TaskReopenInput = {}) =>
          inside<Task[]>(`/tasks/${enc(idOrKey)}/reopen`, { method: "POST", body: opts }),
        duplicate: (idOrKey: string, options: CreateRequestOptions = {}) =>
          inside<DuplicateTaskResult>(`/tasks/${enc(idOrKey)}/duplicate`, {
            method: "POST",
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        restore: (idOrKey: string) =>
          inside<RestoreResult>(`/tasks/${enc(idOrKey)}/restore`, { method: "POST" }),
        reorder: (input: TaskReorderInput) => inside<void>("/tasks/reorder", { method: "POST", body: input }),
        bulk: (input: TaskBulkInput) =>
          inside<TaskBulkResult>("/tasks/bulk", { method: "POST", body: input }),
        undoBatch: (batchId: string) =>
          inside<BatchUndoResult>(`/batches/${enc(batchId)}/undo`, { method: "POST" }),
      },

      comments: {
        list: (taskIdOrKey: string, query?: CommentPageQuery) =>
          inside<CommentListResult>(`/tasks/${enc(taskIdOrKey)}/comments`, { query }),
        create: (
          taskIdOrKey: string,
          body: string,
          options: { needsAnswer?: boolean; suggestedAnswers?: string[] } & CreateRequestOptions = {},
          createOptions: CreateRequestOptions = {},
        ) => {
          const idempotencyKey = createOptions.idempotencyKey ?? options.idempotencyKey;
          return inside<TaskComment>(`/tasks/${enc(taskIdOrKey)}/comments`, {
            method: "POST",
            body: {
              body,
              ...(options.needsAnswer ? { needsAnswer: true } : {}),
              ...(options.suggestedAnswers !== undefined
                ? { suggestedAnswers: options.suggestedAnswers }
                : {}),
            },
            ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          });
        },
        update: (
          id: string,
          input: string | CommentUpdateInput,
          options?: { expected?: CommentUpdateExpected } | CommentUpdateExpected,
        ) => {
          let payload: CommentPatch;
          if (typeof input === "string") {
            const expected =
              options && "expected" in options
                ? options.expected
                : (options as CommentUpdateExpected | undefined);
            payload = { body: input, ...(expected !== undefined ? { expected } : {}) };
          } else {
            payload = input;
          }
          return inside<TaskComment>(`/comments/${enc(id)}`, { method: "PATCH", body: payload });
        },
        delete: (id: string) => inside<void>(`/comments/${enc(id)}`, { method: "DELETE" }),
        restore: (id: string) => inside<RestoreResult>(`/comments/${enc(id)}/restore`, { method: "POST" }),
        dismiss: (id: string) => inside<TaskComment>(`/comments/${enc(id)}/dismiss`, { method: "POST" }),
        undismiss: (id: string) => inside<TaskComment>(`/comments/${enc(id)}/undismiss`, { method: "POST" }),
      },

      activity: {
        list: (query: ActivityListQuery) => inside<TaskActivityEntry[]>("/activity", { query }),
        feed: (query?: ActivityFeedQuery) => inside<ActivityFeedResult>("/activity", { query }),
        unseen: () => inside<ActivityUnseenCounts>("/activity/unseen"),
      },

      reminders: {
        confirm: (ids: string[]) =>
          inside<ReminderConfirmResult>("/reminders/confirm", { method: "POST", body: { ids } }),
      },

      assignments: {
        markSeen: (ids: string[]) =>
          inside<AssignmentSeenResult>("/assignments/seen", { method: "POST", body: { ids } }),
      },

      agentChanges: {
        list: () => inside<AgentChangesResult>("/agent-changes"),
        markSeen: (input: AgentSeenInput) =>
          inside<Settings>("/agent-changes/seen", { method: "POST", body: input }),
      },

      calendar: {
        list: (query: CalendarQuery) => inside<CalendarTask[]>("/calendar", { query }),
      },

      home: {
        get: (query?: HomeQuery) => inside<HomeTaskGroups>("/home", { query }),
      },

      trash: {
        list: (query?: TrashQuery) => inside<TrashListResult>("/trash", { query }),
        restore: (batchId: string) =>
          inside<RestoreResult>(`/trash/${enc(batchId)}/restore`, { method: "POST" }),
      },

      /** Settings of this workspace, with the person's own time zone and time format to read. */
      settings: {
        get: () => inside<Settings>("/settings"),
        update: (patch: SettingsPatch) => inside<Settings>("/settings", { method: "PATCH", body: patch }),
      },

      tokens: {
        list: ((query?: TokenListQuery) => inside<ApiTokenRecord[]>("/tokens", { query })) as {
          (query: TokenListQuery & { all: true }): Promise<ListedApiToken[]>;
          (query?: TokenListQuery): Promise<ApiTokenRecord[]>;
        },
        create: (input: TokenCreateInput) =>
          inside<CreateTokenResponse>("/tokens", { method: "POST", body: input }),
        delete: (id: string) => inside<void>(`/tokens/${enc(id)}`, { method: "DELETE" }),
      },

      subscribe: (onEvent: (event: TaskboardEvent) => void, opts?: SubscribeOptions) =>
        subscribeTo(base, onEvent, opts),
    };
  }

  return {
    auth: {
      setupStatus: () => request<SetupStatus>("/auth/setup"),
      setup: (input: SetupAccountInput) =>
        request<LoginResponse>("/auth/setup", { method: "POST", body: input }),
      login: (username: string, password: string) =>
        request<LoginResponse>("/auth/login", { method: "POST", body: { username, password } }),
      changePassword: (current: string, next: string) =>
        request<LoginResponse>("/auth/password", { method: "POST", body: { current, next } }),
      changeUsername: (input: UsernameChangeInput) =>
        request<LoginResponse>("/auth/username", { method: "POST", body: input }),
      changeEmail: (input: EmailChangeInput) =>
        request<LoginResponse>("/auth/email", { method: "POST", body: input }),
      inspectLink: (token: string) =>
        request<InspectedLink>("/auth/link", { method: "POST", body: { token } }),
      acceptLink: (input: AcceptLinkInput) =>
        request<LoginResponse>("/auth/link/accept", { method: "POST", body: input }),
      /** Uses an invite as the account that is signed in. */
      joinWithLink: (token: string) =>
        request<LoginResponse>("/auth/link/accept", { method: "POST", body: { token, join: true } }),
      logout: () => request<void>("/auth/logout", { method: "POST" }),
      me: () => request<MeResponse>("/auth/me"),
    },

    /** One's own time zone and time format, the same in every workspace. */
    settings: {
      get: () => request<OwnSettings>("/settings"),
      update: (patch: OwnSettingsPatch) =>
        request<OwnSettings>("/settings", { method: "PATCH", body: patch }),
    },

    workspaces: {
      /** The ones this person is in, archived ones too; for a key the one it is for. */
      list: () => request<Workspace[]>("/workspaces"),
    },
    workspace,

    /** For the server's owner and admins. */
    server: {
      accounts: {
        list: () => request<Account[]>("/server/accounts"),
        create: (input: CreateAccountInput, options: CreateRequestOptions = {}) =>
          request<Account>("/server/accounts", {
            method: "POST",
            body: input,
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        update: (id: string, patch: UpdateAccountInput) =>
          request<Account>(`/server/accounts/${enc(id)}`, { method: "PATCH", body: patch }),
        setPassword: (id: string, password: string) =>
          request<Account>(`/server/accounts/${enc(id)}/password`, { method: "POST", body: { password } }),
      },
      resetLinks: {
        list: () => request<ResetLink[]>("/server/reset-links"),
        create: (userId: string, options: CreateRequestOptions = {}) =>
          request<Created<ResetLink>>("/server/reset-links", {
            method: "POST",
            body: { userId },
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        revoke: (id: string) => request<void>(`/server/reset-links/${enc(id)}`, { method: "DELETE" }),
      },
      workspaces: {
        list: () => request<ServerWorkspace[]>("/server/workspaces"),
        create: (input: CreateWorkspaceInput, options: CreateRequestOptions = {}) =>
          request<ServerWorkspace>("/server/workspaces", {
            method: "POST",
            body: input,
            ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
          }),
        setAddress: (id: string, slug: string) =>
          request<ServerWorkspace>(`/server/workspaces/${enc(id)}`, { method: "PATCH", body: { slug } }),
        /** Who could take over a workspace whose owner is turned off. */
        ownerCandidates: (id: string) =>
          request<Pick<PublicUser, "id" | "username">[]>(`/server/workspaces/${enc(id)}/owner-candidates`),
        setOwner: (id: string, userId: string) =>
          request<ServerWorkspace>(`/server/workspaces/${enc(id)}/owner`, {
            method: "POST",
            body: { userId },
          }),
      },
    },
  };
}

export type TaskboardClient = ReturnType<typeof createClient>;
export type WorkspaceClient = ReturnType<TaskboardClient["workspace"]>;
