import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createClient, TaskboardApiError } from "@taskboard/client";
import { accountKeyOf } from "./accountKey";
import { queryKeys } from "./keys";
import { type Me, meOf } from "./me";
import { clientId } from "./ownEvents";

/** Bumped whenever this browser switches account, so answers started before it are dropped. */
let requestGeneration = 0;

/** The generation a request starts in; a bare fetch can use it to keep its answer out of caches. */
export function currentRequestGeneration(): number {
  return requestGeneration;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function neverAnswer<T>(): Promise<T> {
  // A request from the previous account must not write its answer into the new account's cache or
  // call any of its error handlers. The write was already sent, so it still reaches the server.
  return new Promise<T>(() => {});
}

async function accountFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const generation = requestGeneration;
  const url = urlOf(input);
  // The event stream stays open across requests and handles account changes on its own.
  if (url.endsWith("/events")) return await globalThis.fetch(input, init);
  try {
    const response = await globalThis.fetch(input, init);
    if (response.status === 204 || response.status === 205 || response.status === 304) {
      if (generation !== requestGeneration) return await neverAnswer();
      return response;
    }
    const text = await response.text();
    if (generation !== requestGeneration) return await neverAnswer();
    return new Response(text, { status: response.status, statusText: response.statusText });
  } catch (error) {
    if (generation !== requestGeneration) return await neverAnswer();
    throw error;
  }
}

const client = createClient({ baseUrl: "", clientId, fetch: accountFetch });

/** Asks who is signed in; the answer of every sign-in goes through `meOf` as well. */
export const loadMe = async (): Promise<Me> => meOf(await client.auth.me());

/** The id of the workspace this tab shows, once known, for what cannot wait. */
export function currentWorkspaceId(): string | null {
  return queryClient.getQueryData<Me | null>(queryKeys.auth)?.workspace?.id ?? null;
}

/** The same for every request; one that starts before anybody knows waits for the session. */
async function workspaceRef(): Promise<string> {
  const known = currentWorkspaceId();
  if (known) return known;
  const me = await queryClient.ensureQueryData<Me | null>({ queryKey: queryKeys.auth, queryFn: loadMe });
  if (!me) throw new TaskboardApiError(401, "unauthorized", "Authentication required");
  if (!me.workspace) throw new TaskboardApiError(404, "not_found", "Workspace not found");
  return me.workspace.id;
}

/** The workspace this tab shows, with what belongs to no workspace beside it. */
export const api = {
  ...client.workspace(workspaceRef),
  auth: client.auth,
  ownSettings: client.settings,
  server: client.server,
};

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler;
}

export function isApiError(error: unknown): error is TaskboardApiError {
  return error instanceof TaskboardApiError;
}

const NETWORK_MESSAGE = "Can't reach the server. Check your connection.";
const NETWORK_TEXT = /failed to fetch|load failed|networkerror|network request failed/i;

/** The text to show for an error, without raw browser network errors. */
const DISABLED_ASSIGNEE = /^assigneeId: "([^"]+)" is disabled$/i;
const MISSING_ASSIGNEE = /^assigneeId: user not found$/i;

function plainMessage(message: string): string {
  const disabled = DISABLED_ASSIGNEE.exec(message.trim());
  if (disabled?.[1]) return `${disabled[1]} is turned off`;
  if (MISSING_ASSIGNEE.test(message.trim())) return "That person no longer exists";
  return message;
}

export function errorMessage(error: unknown, fallback: string): string;
export function errorMessage(error: unknown, fallback?: string): string | undefined;
export function errorMessage(error: unknown, fallback?: string): string | undefined {
  if (isApiError(error)) {
    if (NETWORK_TEXT.test(error.message)) return NETWORK_MESSAGE;
    return plainMessage(error.message);
  }
  if (error instanceof Error && NETWORK_TEXT.test(error.message)) return NETWORK_MESSAGE;
  return fallback;
}

function isUnauthorized(error: unknown): boolean {
  return isApiError(error) && error.status === 401;
}

function shouldRetry(failureCount: number, error: unknown): boolean {
  if (isApiError(error) && [400, 401, 403, 404, 429].includes(error.status)) {
    return false;
  }
  return failureCount < 2;
}

const RECOVERY_MS = 5000;

/**
 * A `refetchInterval` that keeps asking while a query's last fetch failed. Nothing else would: the
 * event stream can stay open through it, and only announces changes.
 */
export function recoverInterval({ state: { error } }: { state: { error: unknown } }): number | false {
  const isFinal = isApiError(error) && [401, 403, 404].includes(error.status);
  return error && !isFinal ? RECOVERY_MS : false;
}

type SignOutListener = (deliberate: boolean) => void;
const signOutListeners = new Set<SignOutListener>();

/** Runs `listener` whenever this browser is found or made signed out. Returns how to stop listening. */
export function onSignOut(listener: SignOutListener): () => void {
  signOutListeners.add(listener);
  return () => {
    signOutListeners.delete(listener);
  };
}

const ACCOUNT_MARKER_KEY = "taskboard-account";

function readAccountMarker(): string | null {
  try {
    return localStorage.getItem(ACCOUNT_MARKER_KEY);
  } catch {
    return null;
  }
}

function writeAccountMarker(key: string): void {
  try {
    localStorage.setItem(ACCOUNT_MARKER_KEY, key);
  } catch {
    // Storage access errors leave the in-memory marker in charge.
  }
}

/** The account whose data this browser last held; kept across sign-out to keep one person's drafts. */
let activeAccount = readAccountMarker();

/** The account this tab shows. Another tab may already know of a newer one. */
export function currentAccount(): string | null {
  return activeAccount;
}

const accountChangeListeners = new Set<(previous: string) => void>();

/** Runs `listener` when a different account signs in in this browser. */
export function onAccountChange(listener: (previous: string) => void): () => void {
  accountChangeListeners.add(listener);
  return () => {
    accountChangeListeners.delete(listener);
  };
}

/** Forgets everything loaded for the user, in memory and on disk. */
export function signOutLocally(deliberate = false) {
  if (deliberate) {
    requestGeneration += 1;
    queryClient.getMutationCache().clear();
  }
  queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0] });
  queryClient.setQueryData(queryKeys.auth, null);
  for (const listener of signOutListeners) listener(deliberate);
}

function handleUnauthorized() {
  signOutLocally();
  unauthorizedHandler?.();
}

let liveUpdates = false;

/** While the event stream is open, changes announce themselves and refocusing needs no refetch. */
export function setLiveUpdates(open: boolean) {
  liveUpdates = open;
}

/** Long enough that a page visited in the last day still opens from cache. */
export const CACHE_GC_MS = 24 * 60 * 60_000;

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      if (isUnauthorized(error)) handleUnauthorized();
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (mutation.options.meta?.ignoreUnauthorized) return;
      if (isUnauthorized(error)) handleUnauthorized();
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: CACHE_GC_MS,
      retry: shouldRetry,
      refetchOnWindowFocus: () => !liveUpdates,
    },
    mutations: {
      retry: false,
      // A write never waits for a connection: offline it fails at once so the text is kept and said so.
      networkMode: "always",
    },
  },
});

queryClient.getQueryCache().subscribe((event) => {
  if (event.type !== "updated" || event.query.queryKey[0] !== queryKeys.auth[0]) return;
  if (event.action.type !== "success") return;
  const next = accountKeyOf(event.query.state.data as Me | null | undefined);
  if (!next) return;
  const previous = activeAccount;
  activeAccount = next;
  if (previous !== null && previous !== next) {
    requestGeneration += 1;
    // Pending mutations of the previous account are no longer ours to show or wait for.
    queryClient.getMutationCache().clear();
    queryClient.removeQueries({
      predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0],
    });
    for (const listener of [...accountChangeListeners]) listener(previous);
  }
  writeAccountMarker(next);
});

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      ignoreUnauthorized?: boolean;
    };
  }
}
