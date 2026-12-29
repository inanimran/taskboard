import type { InspectedLink } from "@taskboard/client";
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

export type LinkGate =
  | { kind: "invalid" }
  | { kind: "invite" }
  | { kind: "reset"; username: string }
  | { kind: "signout"; signedInAs: string; target: string | null; linkKind: "invite" | "reset" };

/** What the link asks for once we know the link and who is signed in here. */
export function gateLink(link: InspectedLink | null, signedInAs: string | null): LinkGate {
  if (!link) return { kind: "invalid" };
  if (signedInAs) {
    if (link.kind === "invite") {
      return { kind: "signout", signedInAs, target: null, linkKind: "invite" };
    }
    if (signedInAs !== link.username) {
      return { kind: "signout", signedInAs, target: link.username, linkKind: "reset" };
    }
  }
  if (link.kind === "invite") return { kind: "invite" };
  return { kind: "reset", username: link.username };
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
