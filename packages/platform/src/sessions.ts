import { createHash, randomBytes } from "node:crypto";
import type { Db } from "@taskboard/database";
import { sessions, users } from "@taskboard/database/schema";
import { eq, lte } from "drizzle-orm";
import { ServiceError } from "./errors";
import { getUser, hashPassword, type ScryptOptions, type User, verifyLoginWithHash } from "./users";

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
export async function createSession(db: Db, userId: string, opts: CreateSessionOptions): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const now = opts.now;
  const ttlDays = opts.ttlDays ?? DEFAULT_SESSION_TTL_DAYS;
  const expiresAt = new Date(now.getTime() + ttlDays * DAY_MS);

  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt: expiresAt.toISOString(),
    createdAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
  });
  return token;
}

type UserRow = { id: string; username: string; createdAt: string };

function userFromRow(row: UserRow): User {
  return { id: row.id, username: row.username, createdAt: row.createdAt };
}

async function createSessionForVerified(
  db: Db,
  userId: string,
  passwordHash: string,
  opts: CreateSessionOptions,
): Promise<{ user: User; sessionToken: string } | null> {
  return await db.transaction(async (tx) => {
    const [row] = await tx.select().from(users).where(eq(users.id, userId)).limit(1).for("update");
    if (!row || row.passwordHash !== passwordHash) return null;
    const sessionToken = await createSession(tx as unknown as Db, userId, opts);
    return { user: userFromRow(row), sessionToken };
  });
}

/**
 * Creates a session only while the user row still has the verified password hash, with the row
 * locked, so a password change that commits between verification and insert leaves no session.
 */
export async function createSessionForVerifiedPassword(
  db: Db,
  userId: string,
  passwordHash: string,
  opts: CreateSessionOptions,
): Promise<string | null> {
  return (await createSessionForVerified(db, userId, passwordHash, opts))?.sessionToken ?? null;
}

/** Verifies credentials and creates the session only if the password is still current at insert. */
export async function loginWithSession(
  db: Db,
  username: string,
  password: string,
  now: Date,
  opts: ScryptOptions = {},
): Promise<{ user: User; sessionToken: string } | null> {
  const verified = await verifyLoginWithHash(db, username, password, opts);
  if (!verified) return null;
  return await createSessionForVerified(db, verified.user.id, verified.passwordHash, { now });
}

/**
 * Replaces the password, removes all old sessions and creates a new session in one transaction.
 * Returns null when the account's password changed since it was verified.
 */
export async function changePasswordAndCreateSession(
  db: Db,
  input: { userId: string; currentPasswordHash: string; nextPassword: string; now: Date },
  opts: ScryptOptions = {},
): Promise<{ user: User; sessionToken: string } | null> {
  const nextPasswordHash = await hashPassword(input.nextPassword, opts.cost);
  return await db.transaction(async (tx) => {
    const [row] = await tx.select().from(users).where(eq(users.id, input.userId)).limit(1).for("update");
    if (!row) throw new ServiceError("not_found", "user not found");
    if (row.passwordHash !== input.currentPasswordHash) return null;
    await tx.update(users).set({ passwordHash: nextPasswordHash }).where(eq(users.id, row.id));
    await tx.delete(sessions).where(eq(sessions.userId, row.id));
    const sessionToken = await createSession(tx as unknown as Db, row.id, { now: input.now });
    return { user: userFromRow(row), sessionToken };
  });
}

export type SessionValidation = { user: User; slid: boolean; expiresAt: Date };

/**
 * Resolves a session token to its user and whether this use slid the expiry forward. Once more than
 * a day has passed since the session was last seen, using it slides the expiry forward to a full
 * session lifetime from now.
 */
export async function validateSessionState(
  db: Db,
  token: string,
  now: Date,
  opts: { slide?: boolean } = {},
): Promise<SessionValidation | null> {
  if (!token) return null;

  const id = hashToken(token);
  const [session] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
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
    await db
      .update(sessions)
      .set({ expiresAt: expiresAt.toISOString(), lastSeenAt: now.toISOString() })
      .where(eq(sessions.id, id));
    slid = true;
  }

  const user = await getUser(db, session.userId);
  if (!user) return null;
  return { user, slid, expiresAt };
}

/** Resolves a session token to its user, optionally without sliding the expiry forward. */
export async function validateSession(
  db: Db,
  token: string,
  now: Date,
  opts: { slide?: boolean } = {},
): Promise<User | null> {
  return (await validateSessionState(db, token, now, opts))?.user ?? null;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  if (!token) return;
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Deletes sessions whose expiry is at or before `now`; returns how many were removed. */
export async function purgeExpiredSessions(db: Db, now: Date): Promise<number> {
  const result = await db.delete(sessions).where(lte(sessions.expiresAt, now.toISOString()));
  return result.rowCount ?? 0;
}
