import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createClient, TaskboardApiError } from "@taskboard/client";
import { accountKeyOf } from "./accountKey";
import { queryKeys } from "./keys";
import type { Me } from "./me";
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

export async function accountFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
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

/** Set while nobody is known to be signed in: what a page still asks for then could only be refused. */
let held: { released: Promise<void>; release: () => void } | null = null;

/** Holds everything that needs a session: from signing out, or finding out, until somebody signs in. */
export function holdRequests(): void {
  if (held) return;
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  held = { released, release };
}

export function releaseRequests(): void {
  held?.release();
  held = null;
  setRefusals(0);
}

export const isHeld = (): boolean => held !== null;

/** Waits until requests go out again. */
export async function whenReleased(): Promise<void> {
  while (held) await held.released;
}

const CONTENT = /\/workspaces\/[^/]+\/(tasks|comments|boards|stages|labels|properties)(\/|\?|$)/;
const TEXTS = ["title", "notes", "body", "name", "description", "properties"];

/** Whether a write saves something typed into the workspace's content, which is worth waiting for. */
function savesText(url: string, { method, body }: RequestInit): boolean {
  if ((method !== "POST" && method !== "PATCH") || typeof body !== "string" || !CONTENT.test(url))
    return false;
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return false;
  }
  if (typeof content !== "object" || content === null) return false;
  return TEXTS.some((field) => Object.hasOwn(content, field));
}

let refusals = 0;
const refusalListeners = new Set<() => void>();

/** How many actions were not carried out because the session was over, until somebody signs in. */
export const refusedActions = (): number => refusals;
export function onRefusedActions(listener: () => void): () => void {
  refusalListeners.add(listener);
  return () => {
    refusalListeners.delete(listener);
  };
}

function setRefusals(next: number): void {
  if (next === refusals) return;
  refusals = next;
  for (const listener of refusalListeners) listener();
}

/**
 * Like `accountFetch`, for what needs a session. It never goes out for another person than the one who asked.
 * While requests are held, typed text and what is only read wait. Anything else, such as leaving a
 * workspace, is refused: carried out after the next sign-in it would come as a surprise.
 */
export async function sessionFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  if (held) {
    if ((init.method ?? "GET") !== "GET" && !savesText(urlOf(input), init)) {
      setRefusals(refusals + 1);
      throw new Error("You were signed out, so this was not done.");
    }
    const generation = requestGeneration;
    await whenReleased();
    if (generation !== requestGeneration) return await neverAnswer();
  }
  return await accountFetch(input, init);
}

/** A client with its own way to send, for a workspace that can close while requests are on their way. */
export const makeClient = (send: typeof fetch = accountFetch) =>
  createClient({ baseUrl: "", clientId, fetch: send });

const client = makeClient();
const sessionClient = makeClient(sessionFetch);

/** Asks who is signed in, and which workspaces they are in. */
export const loadMe = (): Promise<Me> => client.auth.me();

/** Who is signed in, as last heard. A workspace's own query client does not know. */
export const currentMe = (): Me | null => queryClient.getQueryData<Me | null>(queryKeys.auth) ?? null;

/**
 * What belongs to a person or the server, whatever workspace a tab shows. Everything inside a
 * workspace goes through `apiOf`, so it can never be asked of another one.
 */
export const api = {
  auth: client.auth,
  ownSettings: sessionClient.settings,
  server: sessionClient.server,
  /** One workspace as a whole: bringing back, leaving. Nothing inside it. */
  workspace: (id: string) => {
    const { rename, archive, unarchive, handOver, leave } = sessionClient.workspace(id);
    return { rename, archive, unarchive, handOver, leave };
  },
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

const sessionEndListeners = new Set<() => void>();

/**
 * Runs `listener` when a session turns out to be over without anybody signing out here, while everything
 * of it is still in place.
 */
export function onSessionEnd(listener: () => void): () => void {
  sessionEndListeners.add(listener);
  return () => {
    sessionEndListeners.delete(listener);
  };
}

const ACCOUNT_MARKER_KEY = "taskboard-account";
/** The account that was signed out here on purpose, in any tab, until somebody signs in again. */
const SIGNED_OUT_KEY = "taskboard-signed-out";

/** Whether an account was signed out on purpose, which also cleared what this browser kept of it. */
export function wasSignedOut(account: string | null): boolean {
  try {
    return account !== null && localStorage.getItem(SIGNED_OUT_KEY) === account;
  } catch {
    return false;
  }
}

/** Before the session goes, so no other tab takes it for one that ended by itself. */
export const markSigningOut = (): void => markSignedOut(activeAccount);
/** It did not go after all. */
export const unmarkSigningOut = (): void => markSignedOut(null);

function markSignedOut(account: string | null): void {
  try {
    if (account) localStorage.setItem(SIGNED_OUT_KEY, account);
    else localStorage.removeItem(SIGNED_OUT_KEY);
  } catch {
    // Other tabs then only see that the session is over.
  }
}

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

/** The account signed in here last, as every tab knows it. */
export const lastAccount = (): string | null => readAccountMarker() ?? activeAccount;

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
  holdRequests();
  if (deliberate) {
    // First of all, so other tabs can tell texts that are cleared now from ones that were sent.
    markSignedOut(activeAccount);
    requestGeneration += 1;
    queryClient.getMutationCache().clear();
  } else if (currentMe()) {
    for (const listener of sessionEndListeners) listener();
  }
  queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0] });
  queryClient.setQueryData(queryKeys.auth, null);
  for (const listener of signOutListeners) listener(deliberate);
}

/** The server says that nobody is signed in here any more. */
export function handleUnauthorized() {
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

export const makeQueryClient = () =>
  new QueryClient({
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

/** Holds who is signed in and what the server's managers see. Each workspace has its own, see `scope.ts`. */
export const queryClient = makeQueryClient();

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
  markSignedOut(null);
  releaseRequests();
});

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      ignoreUnauthorized?: boolean;
    };
  }
}
