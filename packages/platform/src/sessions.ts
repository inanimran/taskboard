import { createHash, randomBytes } from "node:crypto";
import type { Db } from "@taskboard/database";
import { sessions } from "@taskboard/database/schema";
import { eq, lte } from "drizzle-orm";
import { getUser, type User } from "./users";

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SESSION_TTL_DAYS = 30;
/** A session's expiry is pushed forward at most once a day, when it is used. */
const SLIDING_UPDATE_MS = DAY_MS;

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/** The stored session id for a raw session token (only its SHA-256 hash is kept). */
export function sessionIdOf(raw: string): string {
  return hashToken(raw);
}

export type CreateSessionOptions = { now: Date; ttlDays?: number };

/** Creates a session and returns the raw token once; only its SHA-256 hash is stored. */
export function createSession(db: Db, userId: string, opts: CreateSessionOptions): string {
  const token = randomBytes(32).toString("base64url");
  const now = opts.now;
  const ttlDays = opts.ttlDays ?? DEFAULT_SESSION_TTL_DAYS;
  const expiresAt = new Date(now.getTime() + ttlDays * DAY_MS);

  db.insert(sessions)
    .values({
      id: hashToken(token),
      userId,
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
    })
    .run();
  return token;
}

export type SessionValidation = { user: User; slid: boolean; expiresAt: Date };

/**
 * Resolves a session token to its user and whether this use slid the expiry forward. Once more than
 * a day has passed since the session was last seen, using it slides the expiry forward to a full
 * session lifetime from now.
 */
export function validateSessionState(
  db: Db,
  token: string,
  now: Date,
  opts: { slide?: boolean } = {},
): SessionValidation | null {
  if (!token) return null;

  const id = hashToken(token);
  const session = db.select().from(sessions).where(eq(sessions.id, id)).get();
  if (!session) return null;

  const nowMs = now.getTime();
  const currentExpires = new Date(session.expiresAt);
  if (currentExpires.getTime() <= nowMs) return null;

  let expiresAt = currentExpires;
  let slid = false;
  const lastSeenMs = Date.parse(session.lastSeenAt ?? session.createdAt);
  if ((opts.slide ?? true) && nowMs - lastSeenMs > SLIDING_UPDATE_MS) {
    // A session keeps its own lifetime (default 30 days) without storing another field.
    const createdForTtl = Date.parse(session.lastSeenAt ?? session.createdAt);
    const expiresForTtl = Date.parse(session.expiresAt);
    const ttlMs =
      Number.isFinite(createdForTtl) && Number.isFinite(expiresForTtl) && expiresForTtl > createdForTtl
        ? expiresForTtl - createdForTtl
        : DEFAULT_SESSION_TTL_DAYS * DAY_MS;
    expiresAt = new Date(nowMs + ttlMs);
    db.update(sessions)
      .set({ expiresAt: expiresAt.toISOString(), lastSeenAt: now.toISOString() })
      .where(eq(sessions.id, id))
      .run();
    slid = true;
  }

  const user = getUser(db, session.userId);
  if (!user) return null;
  return { user, slid, expiresAt };
}

/** Resolves a session token to its user, optionally without sliding the expiry forward. */
export function validateSession(
  db: Db,
  token: string,
  now: Date,
  opts: { slide?: boolean } = {},
): User | null {
  return validateSessionState(db, token, now, opts)?.user ?? null;
}

export function deleteSession(db: Db, token: string): void {
  if (!token) return;
  db.delete(sessions)
    .where(eq(sessions.id, hashToken(token)))
    .run();
}

/** Deletes sessions whose expiry is at or before `now`; returns how many were removed. */
export function purgeExpiredSessions(db: Db, now: Date): number {
  return db.delete(sessions).where(lte(sessions.expiresAt, now.toISOString())).run().changes;
}
