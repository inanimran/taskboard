import type {
  AcceptLinkInput,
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
  CreatedUserLink,
  CreateTokenResponse,
  CreateUserInput,
  CreateUserLinkInput,
  DeleteStageResult,
  DuplicateTaskResult,
  EmailChangeInput,
  HomeQuery,
  HomeTaskGroups,
  InspectedLink,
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
  PropertyPatch,
  ReminderConfirmResult,
  RestoreResult,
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
  UpdateUserInput,
  UserLink,
  UserListItem,
  UsernameChangeInput,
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

  async function request<T>(
    path: string,
    opts: { method?: string; body?: unknown; query?: object; idempotencyKey?: string } = {},
  ): Promise<T> {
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

  function subscribe(onEvent: (event: TaskboardEvent) => void, opts: SubscribeOptions = {}): () => void {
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

    // EventSource cannot set the client-id header, so use fetch streaming when one is configured.
    if (typeof EventSource !== "undefined" && !token && !clientId) {
      let source: EventSource | null = null;
      let opened = false;
      let failures = 0;
      let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
      const scheduleSourceReconnect = () => {
        if (stopped) return;
        if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));
        failures += 1;
        report("reconnecting");
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          connectSource();
        }, delay);
      };
      const connectSource = () => {
        if (stopped) return;
        source = new EventSource(`${api}/events`, { withCredentials: true });
        source.onopen = () => {
          if (stopped) return;
          failures = 0;
          report("open");
          if (opened) emitResync();
          opened = true;
        };
        source.onmessage = (message) => {
          if (!stopped) deliver(message.data);
        };
        source.onerror = () => {
          if (stopped) return;
          if (source?.readyState === EventSource.CLOSED) {
            source.close();
            source = null;
            scheduleSourceReconnect();
          } else {
            report("reconnecting");
          }
        };
      };
      connectSource();
      return () => {
        stopped = true;
        if (reconnectTimer !== undefined) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        source?.close();
        source = null;
      };
    }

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
        response = await fetchImpl(`${api}/events`, {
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
      if (response.status === 401) {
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

    users: {
      list: () => request<UserListItem[]>("/users"),
      create: (input: CreateUserInput, options: CreateRequestOptions = {}) =>
        request<AdminUser>("/users", {
          method: "POST",
          body: input,
          ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        }),
      update: (id: string, patch: UpdateUserInput) =>
        request<AdminUser>(`/users/${enc(id)}`, { method: "PATCH", body: patch }),
      setPassword: (id: string, password: string) =>
        request<AdminUser>(`/users/${enc(id)}/password`, {
          method: "POST",
          body: { password },
        }),
      links: () => request<UserLink[]>("/users/links"),
      createLink: (input: CreateUserLinkInput, options: CreateRequestOptions = {}) =>
        request<CreatedUserLink>("/users/links", {
          method: "POST",
          body: input,
          ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        }),
      revokeLink: (id: string) => request<void>(`/users/links/${enc(id)}`, { method: "DELETE" }),
    },

    boards: {
      list: (query?: BoardListQuery) => request<BoardListResult>("/boards", { query }),
      create: (input: NewBoardInput, options: CreateRequestOptions = {}) =>
        request<BoardCreated>("/boards", {
          method: "POST",
          body: input,
          ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        }),
      get: (id: string) => request<BoardDetail>(`/boards/${enc(id)}`),
      update: (id: string, patch: BoardPatch) =>
        request<Board>(`/boards/${enc(id)}`, { method: "PATCH", body: patch }),
      delete: (id: string) => request<void>(`/boards/${enc(id)}`, { method: "DELETE" }),
      restore: (id: string) => request<RestoreResult>(`/boards/${enc(id)}/restore`, { method: "POST" }),
      archive: (id: string) => request<Board>(`/boards/${enc(id)}/archive`, { method: "POST" }),
      unarchive: (id: string) => request<Board>(`/boards/${enc(id)}/unarchive`, { method: "POST" }),
      setDefault: (id: string) => request<Board>(`/boards/${enc(id)}/default`, { method: "POST" }),
      star: (id: string, starred: boolean) =>
        request<Board>(`/boards/${enc(id)}/star`, { method: "POST", body: { starred } }),
      reorder: (ids: string[]) => request<void>("/boards/reorder", { method: "POST", body: { ids } }),
      cards: (id: string, query?: BoardCardsQuery) =>
        request<BoardCards>(`/boards/${enc(id)}/cards`, { query }),
    },

    stages: {
      list: (boardId: string) => request<BoardStage[]>(`/boards/${enc(boardId)}/stages`),
      create: (boardId: string, input: NewStageInput, options: CreateRequestOptions = {}) =>
        request<BoardStage>(`/boards/${enc(boardId)}/stages`, {
          method: "POST",
          body: input,
          ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        }),
      update: (id: string, patch: StagePatch) =>
        request<BoardStage>(`/stages/${enc(id)}`, { method: "PATCH", body: patch }),
      delete: (id: string, input?: StageDeleteInput) =>
        request<DeleteStageResult>(`/stages/${enc(id)}`, { method: "DELETE", body: input ?? {} }),
      restore: (id: string) => request<RestoreResult>(`/stages/${enc(id)}/restore`, { method: "POST" }),
      reorder: (boardId: string, ids: string[]) =>
        request<BoardStage[]>(`/boards/${enc(boardId)}/stages/reorder`, {
          method: "POST",
          body: { ids },
        }),
    },

    properties: {
      list: (boardId: string) => request<BoardProperty[]>(`/boards/${enc(boardId)}/properties`),
      create: (boardId: string, input: NewPropertyInput) =>
        request<BoardProperty>(`/boards/${enc(boardId)}/properties`, { method: "POST", body: input }),
      update: (id: string, patch: PropertyPatch) =>
        request<BoardProperty>(`/properties/${enc(id)}`, { method: "PATCH", body: patch }),
      delete: (id: string) => request<void>(`/properties/${enc(id)}`, { method: "DELETE" }),
      reorder: (boardId: string, ids: string[]) =>
        request<BoardProperty[]>(`/boards/${enc(boardId)}/properties/reorder`, {
          method: "POST",
          body: { ids },
        }),
    },

    labels: {
      list: (boardId: string) => request<Label[]>(`/boards/${enc(boardId)}/labels`),
      create: (boardId: string, input: NewLabelInput) =>
        request<Label>(`/boards/${enc(boardId)}/labels`, { method: "POST", body: input }),
      update: (id: string, patch: LabelPatch) =>
        request<Label>(`/labels/${enc(id)}`, { method: "PATCH", body: patch }),
      delete: (id: string) => request<void>(`/labels/${enc(id)}`, { method: "DELETE" }),
    },

    tasks: {
      list: (query?: TaskQuery) => request<TaskListResult>("/tasks", { query }),
      agentPrompt: (idOrKey: string) => request<AgentPromptResult>(`/tasks/${enc(idOrKey)}/agent-prompt`),
      create: (input: NewTask, options: CreateRequestOptions = {}) =>
        request<Task>("/tasks", {
          method: "POST",
          body: input,
          ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        }),
      get: (idOrKey: string) => request<Task>(`/tasks/${enc(idOrKey)}`),
      update: (idOrKey: string, patch: TaskPatch) =>
        request<Task>(`/tasks/${enc(idOrKey)}`, { method: "PATCH", body: patch }),
      delete: (idOrKey: string) => request<void>(`/tasks/${enc(idOrKey)}`, { method: "DELETE" }),
      move: (idOrKey: string, move: TaskMove) =>
        request<Task>(`/tasks/${enc(idOrKey)}/move`, { method: "POST", body: move }),
      moveToDay: (idOrKey: string, day: string) =>
        request<Task>(`/tasks/${enc(idOrKey)}/move-to-day`, { method: "POST", body: { day } }),
      setLabels: (idOrKey: string, labelIds: string[]) =>
        request<Task>(`/tasks/${enc(idOrKey)}/labels`, { method: "PUT", body: { labelIds } }),
      subtasks: (idOrKey: string) => request<Task[]>(`/tasks/${enc(idOrKey)}/subtasks`),
      tree: (idOrKey: string) => request<TaskTreeNode[]>(`/tasks/${enc(idOrKey)}/tree`),
      breadcrumb: (idOrKey: string) => request<TaskBreadcrumbItem[]>(`/tasks/${enc(idOrKey)}/breadcrumb`),
      complete: (idOrKey: string, opts: CompleteOptions = {}) =>
        request<CompleteResult>(`/tasks/${enc(idOrKey)}/complete`, { method: "POST", body: opts }),
      reopen: (idOrKey: string, opts: TaskReopenInput = {}) =>
        request<Task[]>(`/tasks/${enc(idOrKey)}/reopen`, { method: "POST", body: opts }),
      duplicate: (idOrKey: string, options: CreateRequestOptions = {}) =>
        request<DuplicateTaskResult>(`/tasks/${enc(idOrKey)}/duplicate`, {
          method: "POST",
          ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
        }),
      restore: (idOrKey: string) =>
        request<RestoreResult>(`/tasks/${enc(idOrKey)}/restore`, { method: "POST" }),
      reorder: (input: TaskReorderInput) => request<void>("/tasks/reorder", { method: "POST", body: input }),
      bulk: (input: TaskBulkInput) => request<TaskBulkResult>("/tasks/bulk", { method: "POST", body: input }),
      undoBatch: (batchId: string) =>
        request<BatchUndoResult>(`/batches/${enc(batchId)}/undo`, { method: "POST" }),
    },

    comments: {
      list: (taskIdOrKey: string, query?: CommentPageQuery) =>
        request<CommentListResult>(`/tasks/${enc(taskIdOrKey)}/comments`, { query }),
      create: (
        taskIdOrKey: string,
        body: string,
        options: { needsAnswer?: boolean; suggestedAnswers?: string[] } & CreateRequestOptions = {},
        createOptions: CreateRequestOptions = {},
      ) => {
        const idempotencyKey = createOptions.idempotencyKey ?? options.idempotencyKey;
        return request<TaskComment>(`/tasks/${enc(taskIdOrKey)}/comments`, {
          method: "POST",
          body: {
            body,
            ...(options.needsAnswer ? { needsAnswer: true } : {}),
            ...(options.suggestedAnswers !== undefined ? { suggestedAnswers: options.suggestedAnswers } : {}),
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
        return request<TaskComment>(`/comments/${enc(id)}`, { method: "PATCH", body: payload });
      },
      delete: (id: string) => request<void>(`/comments/${enc(id)}`, { method: "DELETE" }),
      restore: (id: string) => request<RestoreResult>(`/comments/${enc(id)}/restore`, { method: "POST" }),
      dismiss: (id: string) => request<TaskComment>(`/comments/${enc(id)}/dismiss`, { method: "POST" }),
      undismiss: (id: string) => request<TaskComment>(`/comments/${enc(id)}/undismiss`, { method: "POST" }),
    },

    activity: {
      list: (query: ActivityListQuery) => request<TaskActivityEntry[]>("/activity", { query }),
      feed: (query?: ActivityFeedQuery) => request<ActivityFeedResult>("/activity", { query }),
      unseen: () => request<ActivityUnseenCounts>("/activity/unseen"),
    },

    reminders: {
      confirm: (ids: string[]) =>
        request<ReminderConfirmResult>("/reminders/confirm", { method: "POST", body: { ids } }),
    },

    assignments: {
      markSeen: (ids: string[]) =>
        request<AssignmentSeenResult>("/assignments/seen", { method: "POST", body: { ids } }),
    },

    agentChanges: {
      list: () => request<AgentChangesResult>("/agent-changes"),
      markSeen: (input: AgentSeenInput) =>
        request<Settings>("/agent-changes/seen", { method: "POST", body: input }),
    },

    calendar: {
      list: (query: CalendarQuery) => request<CalendarTask[]>("/calendar", { query }),
    },

    home: {
      get: (query?: HomeQuery) => request<HomeTaskGroups>("/home", { query }),
    },

    trash: {
      list: (query?: TrashQuery) => request<TrashListResult>("/trash", { query }),
      restore: (batchId: string) =>
        request<RestoreResult>(`/trash/${enc(batchId)}/restore`, { method: "POST" }),
    },

    settings: {
      get: () => request<Settings>("/settings"),
      update: (patch: SettingsPatch) => request<Settings>("/settings", { method: "PATCH", body: patch }),
    },

    tokens: {
      list: ((query?: TokenListQuery) => request<ApiTokenRecord[]>("/tokens", { query })) as {
        (query: TokenListQuery & { all: true }): Promise<ListedApiToken[]>;
        (query?: TokenListQuery): Promise<ApiTokenRecord[]>;
      },
      create: (input: TokenCreateInput) =>
        request<CreateTokenResponse>("/tokens", { method: "POST", body: input }),
      delete: (id: string) => request<void>(`/tokens/${enc(id)}`, { method: "DELETE" }),
    },

    subscribe,
  };
}

export type TaskboardClient = ReturnType<typeof createClient>;
