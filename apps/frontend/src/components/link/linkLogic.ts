import type { InspectedLink, MeResponse, Workspace } from "@taskboard/client";
import { isApiError } from "../../api/client";

export function tokenFromHash(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  return raw.trim();
}

/** The full link as the person should receive it, built from where taskboard is served. */
export function linkAddress(origin: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = origin.replace(/\/+$/, "");
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}

export type LinkLoadErrorKind = "away" | "invalid" | "throttled";

export function retryAfterSecondsFrom(error: unknown, fallback = 60): number {
  if (!isApiError(error)) return fallback;
  const details = error.details as { retryAfterSeconds?: unknown } | undefined;
  const seconds = details?.retryAfterSeconds;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? Math.ceil(seconds)
    : fallback;
}

export function classifyLinkError(error: unknown): {
  kind: LinkLoadErrorKind;
  retryAfterSeconds?: number;
} {
  if (isApiError(error)) {
    if (error.status === 429) {
      return { kind: "throttled", retryAfterSeconds: retryAfterSecondsFrom(error) };
    }
    if (error.status === 400 || error.status === 422) return { kind: "invalid" };
  }
  return { kind: "away" };
}

/** A link accept 400 can be a form mistake or a link that just stopped working. */
export function isInvalidLinkError(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.status === 400 || error.status === 422) &&
    /link (is )?invalid|link (has )?expired|no longer works/i.test(error.message)
  );
}

/** What somebody chose on the page, where there is more than one way on. */
export type LinkChoice = "other-account" | "sign-in" | null;

export type LinkView =
  | { kind: "invalid" }
  | { kind: "archived"; workspaceName: string }
  /** Signed in and already in the workspace; the link stays unused. */
  | { kind: "member"; workspace: Workspace }
  /** Signed in: joins with that account. */
  | { kind: "join"; link: Invite }
  /** Asks before signing out to use another account. */
  | { kind: "switch"; link: Invite }
  | { kind: "wrong-person"; username: string }
  | { kind: "new"; link: Invite }
  | { kind: "sign-in"; link: Invite }
  | { kind: "reset"; username: string };

type Invite = Extract<InspectedLink, { kind: "invite" }>;

/** What the page shows once we know the link and who is signed in here. */
export function linkView(
  link: InspectedLink | null,
  me: Pick<MeResponse, "user" | "workspaces"> | null,
  choice: LinkChoice,
): LinkView {
  if (!link) return { kind: "invalid" };
  const user = me?.user ?? null;
  if (link.kind === "reset") {
    const isOther = user !== null && user.username !== link.username;
    return { kind: isOther ? "wrong-person" : "reset", username: link.username };
  }
  if (link.archived) return { kind: "archived", workspaceName: link.workspaceName };
  if (!user) return { kind: choice === "sign-in" ? "sign-in" : "new", link };
  if (choice === "other-account") return { kind: "switch", link };
  const workspace = me?.workspaces.find((item) => item.id === link.workspaceId);
  return workspace ? { kind: "member", workspace } : { kind: "join", link };
}

export function initialLinkState(token: string): "invalid" | "checking" {
  return token.trim() ? "checking" : "invalid";
}

export type LinkRequest = { token: string; generation: number };

export function initialLinkRequest(token: string): LinkRequest {
  return { token, generation: 0 };
}

/** A new token from the hash starts a fresh request; the same or an empty hash changes nothing. */
export function nextLinkRequest(current: LinkRequest, hash: string): LinkRequest | null {
  const token = tokenFromHash(hash);
  if (!token || token === current.token) return null;
  return { token, generation: current.generation + 1 };
}

/** Whether an answer belongs to the request still being checked, not an earlier token. */
export function linkAnswerIsCurrent(answerGeneration: number, currentGeneration: number): boolean {
  return answerGeneration === currentGeneration;
}
