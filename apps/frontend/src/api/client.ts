import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createClient, type MeResponse, TaskboardApiError } from "@taskboard/client";
import { accountKeyOf } from "./accountKey";
import { queryKeys } from "./keys";
import { clientId } from "./ownEvents";

export const api = createClient({ baseUrl: "", clientId });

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
export function errorMessage(error: unknown, fallback: string): string;
export function errorMessage(error: unknown, fallback?: string): string | undefined;
export function errorMessage(error: unknown, fallback?: string): string | undefined {
  if (isApiError(error)) {
    if (NETWORK_TEXT.test(error.message)) return NETWORK_MESSAGE;
    return error.message;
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
  const next = accountKeyOf(event.query.state.data as MeResponse | null | undefined);
  if (!next) return;
  if (activeAccount !== null && activeAccount !== next) {
    queryClient.removeQueries({
      predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0],
    });
    for (const listener of [...accountChangeListeners]) listener(activeAccount);
  }
  activeAccount = next;
  writeAccountMarker(next);
});

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      ignoreUnauthorized?: boolean;
    };
  }
}
