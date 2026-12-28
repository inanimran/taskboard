import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { sessions, type UserRole, userLinks, users } from "@taskboard/database/schema";
import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { ServiceError } from "./errors";
import { canManageAccount, canManageMember } from "./roles";
import { createSession } from "./sessions";
import { platformTransaction } from "./transaction";

const DEFAULT_SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 1024;
const MAX_USERNAME_LENGTH = 50;
const MAX_EMAIL_LENGTH = 254;

const DUMMY_SALT = Buffer.from("dummy-salt-for-timing-0000");

const EMAIL_LOCAL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
const EMAIL_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const USERNAME_CHARS = /^[a-z0-9._-]+$/;

type UserRow = typeof users.$inferSelect;

/** A user as the rest of the app sees it; the password hash never leaves this module. */
export type User = Omit<UserRow, "passwordHash" | "lastActiveAt">;

export type BootstrapUserInput = { username: string; email: string; password: string };
export type CreateUserInput = { username: string; email: string; password: string; role: string };
export type CredentialUpdate = { username?: string; email?: string; password?: string };
export type AdminUserPatch = {
  role?: string;
  disabled?: boolean;
  username?: string;
  email?: string;
};
/** `cost` is the scrypt work factor N (a power of two); tests use 1024, production 32768. */
export type ScryptOptions = { cost?: number };
export type UserWriteOptions = ScryptOptions & { now?: Date };
export type CredentialWriteOptions = UserWriteOptions & {
  /** HTTP account changes only run while the account is still enabled. */
  requireEnabled?: boolean;
  /** For HTTP account changes: the password hash that was verified for this request. */
  expectedPasswordHash?: string;
};
export type AdminWriteOptions = UserWriteOptions & { actorId: string };
/** `local` is only for the local recovery CLI, which already has database access. */
export type AdminUpdateOptions = AdminWriteOptions & { local?: boolean };

const ROLE_RANK: Record<UserRole, number> = { owner: 3, admin: 2, member: 1 };

function isDemotion(from: UserRole, to: UserRole): boolean {
  return ROLE_RANK[to] < ROLE_RANK[from];
}

function manageRefusal(actorRole: UserRole, targetRole: UserRole | null): string {
  if (targetRole === "owner") return "You can't change this account";
  if (targetRole === "admin") {
    return actorRole === "owner" ? "You can't change this account" : "Only the owner can do that";
  }
  return "Only an admin can do that";
}

/** Locks the given account rows in ascending id order, so concurrent changes cannot deadlock. */
export async function lockUsers(db: Db, ids: string[]): Promise<Map<string, User>> {
  const found = new Map<string, User>();
  const sorted = [...new Set(ids)].sort();
  for (const id of sorted) {
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1).for("no key update");
    if (row) found.set(id, userFromRow(row));
  }
  return found;
}

/** The acting session's account, which must still exist and be enabled. */
export function actorOf(locked: Map<string, User>, actorId: string): User {
  const actor = locked.get(actorId);
  if (!actor || actor.disabledAt !== null) {
    throw new ServiceError("forbidden", "Only an admin can do that");
  }
  return actor;
}

/** Applies the one account-management rule and gives a plain refusal. */
export function assertCanManage(actor: User, targetRole: UserRole | null): void {
  if (!canManageAccount(actor.role, targetRole)) {
    throw new ServiceError("forbidden", manageRefusal(actor.role, targetRole));
  }
}

export function assertCanManageMember(actor: User, targetRole: UserRole | null): void {
  if (!canManageMember(actor.role, targetRole)) {
    throw new ServiceError("forbidden", manageRefusal(actor.role, targetRole));
  }
}

/** The password-hashing work factor N, validated; reads TASKBOARD_SCRYPT_COST when unset. */
export function resolveScryptCost(cost?: number): number {
  const raw = cost ?? (process.env.TASKBOARD_SCRYPT_COST?.trim() || DEFAULT_SCRYPT_N);
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 2 ** 10 || value > 2 ** 20 || (value & (value - 1)) !== 0) {
    throw new ServiceError("invalid", "scrypt cost must be a power of two from 1024 to 1048576");
  }
  return value;
}

function scryptMaxMem(n: number): number {
  return Math.max(64 * 1024 * 1024, 256 * n * SCRYPT_R);
}

function deriveKey(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
  keyLen = SCRYPT_KEY_BYTES,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLen, { N: n, r, p, maxmem: scryptMaxMem(n) }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export function userFromRow(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    disabledAt: row.disabledAt,
    createdAt: row.createdAt,
  };
}

const LAST_ACTIVE_THROTTLE_MS = 60_000;

/** Records account activity at most once a minute, so it stays after sessions are deleted. */
export async function touchUserActivity(db: Db, userId: string, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - LAST_ACTIVE_THROTTLE_MS).toISOString();
  await db
    .update(users)
    .set({ lastActiveAt: nowIso })
    .where(and(eq(users.id, userId), or(isNull(users.lastActiveAt), lte(users.lastActiveAt, cutoff))));
}

export function validateUsername(username: string): string {
  const value = username.trim().toLowerCase();
  if (!value) throw new ServiceError("invalid", "username is required");
  if (value.length > MAX_USERNAME_LENGTH) {
    throw new ServiceError("invalid", `username must be at most ${MAX_USERNAME_LENGTH} characters`);
  }
  if (!USERNAME_CHARS.test(value)) {
    throw new ServiceError("invalid", "Use only the letters a to z, numbers, dots, dashes and underscores");
  }
  if (value === "system") {
    throw new ServiceError("invalid", 'username cannot be "system"');
  }
  return value;
}

export function validateEmail(email: string): string {
  const value = email.trim().toLowerCase();
  if (!value) throw new ServiceError("invalid", "Enter an email address");
  if (value.length > MAX_EMAIL_LENGTH) {
    throw new ServiceError("invalid", `email must be at most ${MAX_EMAIL_LENGTH} characters`);
  }
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) {
    throw new ServiceError("invalid", "Enter a valid email address");
  }
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const labels = domain.split(".");
  if (
    local.length > 64 ||
    !EMAIL_LOCAL.test(local) ||
    labels.length < 2 ||
    labels.some((label) => !EMAIL_LABEL.test(label)) ||
    (labels[labels.length - 1]?.length ?? 0) < 2
  ) {
    throw new ServiceError("invalid", "Enter a valid email address");
  }
  return value;
}

export function validateRole(role: string): "admin" | "member" {
  if (role === "owner") throw new ServiceError("forbidden", "The owner role can't be given");
  if (role === "admin" || role === "member") return role;
  throw new ServiceError("invalid", "Role must be admin or member");
}

function assertPasswordBytes(password: string): void {
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    throw new ServiceError("invalid", `password must be at most ${MAX_PASSWORD_BYTES} bytes`);
  }
}

export function mapUserUniqueError(err: unknown): never {
  if (dbErrorCode(err) === "23505") {
    const constraint = dbErrorConstraint(err);
    if (constraint === "users_username_unique") {
      throw new ServiceError("conflict", "That username is already taken");
    }
    if (constraint === "users_email_unique") {
      throw new ServiceError("conflict", "That email is already taken");
    }
    if (constraint === "users_owner_unique") {
      throw new ServiceError("conflict", "An owner already exists");
    }
  }
  throw err;
}

export async function hashPassword(password: string, cost?: number): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ServiceError("invalid", `password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  assertPasswordBytes(password);
  const n = resolveScryptCost(cost);
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const key = await deriveKey(password, salt, n, SCRYPT_R, SCRYPT_P);
  return `scrypt$${n}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

type ParsedHash = { n: number; r: number; p: number; salt: Buffer; hash: Buffer };

function parseHash(encoded: string): ParsedHash | null {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(n) ||
    n < 2 ** 10 ||
    n > 2 ** 20 ||
    (n & (n - 1)) !== 0 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16
  ) {
    return null;
  }
  const salt = Buffer.from(parts[4] as string, "base64");
  const hash = Buffer.from(parts[5] as string, "base64");
  if (salt.length === 0 || hash.length === 0) return null;
  return { n, r, p, salt, hash };
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parsed = parseHash(encoded);
  if (!parsed) return false;
  const key = await deriveKey(password, parsed.salt, parsed.n, parsed.r, parsed.p, parsed.hash.length);
  return key.length === parsed.hash.length && timingSafeEqual(key, parsed.hash);
}

/** A dummy hash compared against when the username is unknown, so timing does not reveal accounts. */
async function dummyVerify(password: string, cost?: number): Promise<false> {
  const n = resolveScryptCost(cost);
  const key = await deriveKey(password, DUMMY_SALT, n, SCRYPT_R, SCRYPT_P);
  const expected = Buffer.alloc(key.length);
  timingSafeEqual(key, expected);
  return false;
}

const BOOTSTRAP_LOCK_A = 0x626f6f74;
const BOOTSTRAP_LOCK_B = 0x75736572;

/** Whether an account exists yet. */
export async function hasUser(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).limit(1);
  return row !== undefined;
}

async function preparedBootstrap(
  db: Db,
  input: BootstrapUserInput,
  opts: ScryptOptions,
): Promise<{ username: string; email: string; passwordHash: string } | null> {
  if (await hasUser(db)) return null;
  const username = validateUsername(input.username);
  const email = validateEmail(input.email);
  const passwordHash = await hashPassword(input.password, opts.cost);
  return { username, email, passwordHash };
}

/** Creates the first owner only when no user exists yet. Returns it, or null when one exists. */
export async function bootstrapUser(
  db: Db,
  input: BootstrapUserInput,
  opts: ScryptOptions = {},
): Promise<User | null> {
  const prepared = await preparedBootstrap(db, input, opts);
  if (!prepared) return null;
  const { username, email, passwordHash } = prepared;

  return platformTransaction(db, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${BOOTSTRAP_LOCK_A}::int4, ${BOOTSTRAP_LOCK_B}::int4)`);
    const [existing] = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing) return null;
    const [row] = await tx
      .insert(users)
      .values({ id: randomUUID(), username, email, passwordHash, role: "owner" })
      .returning();
    return userFromRow(row as UserRow);
  });
}

/** Creates the first owner and its session in one transaction. */
export async function bootstrapUserWithSession(
  db: Db,
  input: BootstrapUserInput,
  now: Date,
  opts: ScryptOptions = {},
): Promise<{ user: User; sessionToken: string } | null> {
  const prepared = await preparedBootstrap(db, input, opts);
  if (!prepared) return null;
  const { username, email, passwordHash } = prepared;

  return platformTransaction(db, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${BOOTSTRAP_LOCK_A}::int4, ${BOOTSTRAP_LOCK_B}::int4)`);
    const [existing] = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing) return null;
    const [row] = await tx
      .insert(users)
      .values({ id: randomUUID(), username, email, passwordHash, role: "owner" })
      .returning();
    if (!row) throw new ServiceError("not_found", "user not found");
    const sessionToken = await createSession(tx as unknown as Db, row.id, { now });
    return { user: userFromRow(row), sessionToken };
  });
}

/** Creates an account below the acting enabled manager. */
export async function createUser(db: Db, input: CreateUserInput, opts: AdminWriteOptions): Promise<User> {
  const username = validateUsername(input.username);
  const email = validateEmail(input.email);
  const role = validateRole(input.role);
  const passwordHash = await hashPassword(input.password, opts.cost);
  try {
    return await platformTransaction(db, async (tx) => {
      const txDb = tx as unknown as Db;
      const locked = await lockUsers(txDb, [opts.actorId]);
      const actor = actorOf(locked, opts.actorId);
      assertCanManage(actor, role);
      const [row] = await tx
        .insert(users)
        .values({ id: randomUUID(), username, email, passwordHash, role })
        .returning();
      if (!row) throw new ServiceError("not_found", "user not found");
      return userFromRow(row);
    });
  } catch (err) {
    mapUserUniqueError(err);
  }
}

/** Every account, oldest first. */
export async function listUsers(db: Db): Promise<User[]> {
  const rows = await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
  return rows.map(userFromRow);
}

export type UserWithActivity = User & { lastActivityAt: string | null };

function latestOf(values: Array<string | null | undefined>): string | null {
  let latest: string | null = null;
  for (const value of values) {
    if (value && (latest === null || value > latest)) latest = value;
  }
  return latest;
}

/** One account with the latest of its stored activity, session use and key use. */
export async function getUserWithActivity(db: Db, id: string): Promise<UserWithActivity | null> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!row) return null;
  const stamp = sql<
    string | null
  >`to_char(max(coalesce(${sessions.lastSeenAt}, ${sessions.createdAt})) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const [sessionRow] = await db.select({ at: stamp }).from(sessions).where(eq(sessions.userId, id));
  const tokenRows = await db.execute<{ at: string | null }>(sql`
    select to_char(max(last_used_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
    from api_tokens
    where user_id = ${id} and last_used_at is not null
  `);
  return {
    ...userFromRow(row),
    lastActivityAt: latestOf([row.lastActiveAt, sessionRow?.at ?? null, tokenRows.rows[0]?.at ?? null]),
  };
}

/** Every account with the latest of its stored, session and key activity, oldest first. */
export async function listUsersWithActivity(db: Db): Promise<UserWithActivity[]> {
  const rows = await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
  const latest = new Map<string, string | null>();
  for (const row of rows) latest.set(row.id, row.lastActiveAt);
  const remember = (userId: string, at: string | null) => {
    if (!at) return;
    latest.set(userId, latestOf([latest.get(userId) ?? null, at]));
  };
  const stamp = sql<
    string | null
  >`to_char(max(coalesce(${sessions.lastSeenAt}, ${sessions.createdAt})) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const sessionRows = await db
    .select({ userId: sessions.userId, at: stamp })
    .from(sessions)
    .groupBy(sessions.userId);
  for (const row of sessionRows) remember(row.userId, row.at);
  const tokenRows = await db.execute<{ user_id: string; at: string | null }>(sql`
    select user_id,
      to_char(max(last_used_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
    from api_tokens
    where last_used_at is not null
    group by user_id
  `);
  for (const row of tokenRows.rows) remember(row.user_id, row.at);
  return rows.map((row) => ({
    ...userFromRow(row),
    lastActivityAt: latest.get(row.id) ?? null,
  }));
}

/** Updates one account's own username, email and/or password; a new password ends sessions and reset links. */
export async function setUserCredentials(
  db: Db,
  userId: string,
  patch: CredentialUpdate,
  opts: CredentialWriteOptions = {},
): Promise<User> {
  const update: { username?: string; email?: string; passwordHash?: string } = {};
  if (patch.username !== undefined) update.username = validateUsername(patch.username);
  if (patch.email !== undefined) update.email = validateEmail(patch.email);
  if (patch.password !== undefined) update.passwordHash = await hashPassword(patch.password, opts.cost);
  const nowIso = (opts.now ?? new Date()).toISOString();

  try {
    return await platformTransaction(db, async (tx) => {
      const [row] = await tx.select().from(users).where(eq(users.id, userId)).limit(1).for("no key update");
      if (!row) throw new ServiceError("not_found", "user not found");
      if (opts.requireEnabled && row.disabledAt !== null) {
        throw new ServiceError("invalid_credentials", "Sign in again to continue");
      }
      if (opts.expectedPasswordHash !== undefined && row.passwordHash !== opts.expectedPasswordHash) {
        throw new ServiceError("invalid_credentials", "Current password is incorrect");
      }
      if (update.username === undefined && update.email === undefined && update.passwordHash === undefined) {
        return userFromRow(row);
      }
      await tx.update(users).set(update).where(eq(users.id, row.id));
      if (update.passwordHash !== undefined) {
        await tx.delete(sessions).where(eq(sessions.userId, row.id));
        await tx
          .update(userLinks)
          .set({ revokedAt: nowIso })
          .where(
            and(
              eq(userLinks.kind, "reset"),
              eq(userLinks.userId, row.id),
              isNull(userLinks.usedAt),
              isNull(userLinks.revokedAt),
            ),
          );
      }
      return userFromRow({
        ...row,
        username: update.username ?? row.username,
        email: update.email ?? row.email,
        passwordHash: update.passwordHash ?? row.passwordHash,
      });
    });
  } catch (err) {
    mapUserUniqueError(err);
  }
}

/** Sets another account's password as an enabled manager; hashes first, then checks the acting account. */
export async function adminSetUserPassword(
  db: Db,
  userId: string,
  password: string,
  opts: AdminWriteOptions,
): Promise<User> {
  const passwordHash = await hashPassword(password, opts.cost);
  const nowIso = (opts.now ?? new Date()).toISOString();
  return await platformTransaction(db, async (tx) => {
    const txDb = tx as unknown as Db;
    const locked = await lockUsers(txDb, [opts.actorId, userId]);
    const actor = actorOf(locked, opts.actorId);
    const target = locked.get(userId);
    if (!target) throw new ServiceError("not_found", "user not found");
    assertCanManage(actor, target.role);
    await tx.update(users).set({ passwordHash }).where(eq(users.id, target.id));
    await tx.delete(sessions).where(eq(sessions.userId, target.id));
    await tx
      .update(userLinks)
      .set({ revokedAt: nowIso })
      .where(
        and(
          eq(userLinks.kind, "reset"),
          eq(userLinks.userId, target.id),
          isNull(userLinks.usedAt),
          isNull(userLinks.revokedAt),
        ),
      );
    return { ...target };
  });
}

type AdminUpdateSet = {
  username?: string;
  email?: string;
  role?: "admin" | "member";
  disabledAt?: string | null;
};

/**
 * Changes an account below the acting manager: role, enabled state, username or email. Locks both
 * user rows in id order so a just-demoted or disabled actor cannot finish a change.
 */
export async function updateUserAdmin(
  db: Db,
  userId: string,
  patch: AdminUserPatch,
  opts: AdminUpdateOptions,
): Promise<User> {
  const set: AdminUpdateSet = {};
  if (patch.username !== undefined) set.username = validateUsername(patch.username);
  if (patch.email !== undefined) set.email = validateEmail(patch.email);
  if (patch.role !== undefined) set.role = validateRole(patch.role);
  const nowIso = (opts.now ?? new Date()).toISOString();
  let updated: User | undefined;

  try {
    await platformTransaction(db, async (tx) => {
      const txDb = tx as unknown as Db;
      const locked = await lockUsers(txDb, [opts.actorId, userId]);
      const target = locked.get(userId);
      if (!target) throw new ServiceError("not_found", "user not found");
      if (!opts.local) {
        const actor = actorOf(locked, opts.actorId);
        if (patch.disabled === true && userId === opts.actorId) {
          throw new ServiceError("forbidden", "You can't disable your own account");
        }
        assertCanManage(actor, target.role);
        if (set.role !== undefined) assertCanManage(actor, set.role);
      }
      if (target.role === "owner" && patch.disabled === true) {
        throw new ServiceError("forbidden", "You can't change this account");
      }
      const nextRole = set.role ?? target.role;
      const roleChanged = nextRole !== target.role;
      const values: AdminUpdateSet = { ...set };
      if (patch.disabled !== undefined) {
        values.disabledAt = patch.disabled ? (target.disabledAt ?? nowIso) : null;
      }
      if (Object.keys(values).length) {
        await tx.update(users).set(values).where(eq(users.id, target.id));
      }
      if (patch.disabled === true) {
        await tx.delete(sessions).where(eq(sessions.userId, target.id));
      }
      if (patch.disabled === true || roleChanged) {
        await tx
          .update(userLinks)
          .set({ revokedAt: nowIso })
          .where(
            and(
              eq(userLinks.kind, "reset"),
              eq(userLinks.userId, target.id),
              isNull(userLinks.usedAt),
              isNull(userLinks.revokedAt),
            ),
          );
      }
      if (patch.disabled === true || isDemotion(target.role, nextRole)) {
        await tx
          .update(userLinks)
          .set({ revokedAt: nowIso })
          .where(
            and(
              eq(userLinks.createdByUserId, target.id),
              isNull(userLinks.usedAt),
              isNull(userLinks.revokedAt),
            ),
          );
      }
      updated = {
        id: target.id,
        username: values.username ?? target.username,
        email: values.email ?? target.email,
        role: values.role ?? target.role,
        disabledAt: values.disabledAt !== undefined ? values.disabledAt : target.disabledAt,
        createdAt: target.createdAt,
      };
    });
  } catch (err) {
    mapUserUniqueError(err);
  }
  if (!updated) throw new ServiceError("not_found", "user not found");
  return updated;
}

function loginWhere(identifier: string) {
  return or(sql`lower(${users.username}) = ${identifier}`, sql`lower(${users.email}) = ${identifier}`);
}

/** The throttle bucket key for an account, shared by its username and email. */
export async function loginThrottleKey(db: Db, identifier: string): Promise<string> {
  const normalized = identifier.trim().toLowerCase();
  const [row] = await db.select({ id: users.id }).from(users).where(loginWhere(normalized)).limit(1);
  return `user:${row?.id ?? normalized}`;
}

export type VerifiedLogin = { user: User; passwordHash: string };

/** Checks credentials (username or email) and returns the password hash that was verified. */
export async function verifyLoginWithHash(
  db: Db,
  username: string,
  password: string,
  opts: ScryptOptions = {},
): Promise<VerifiedLogin | null> {
  assertPasswordBytes(password);
  const normalized = username.trim().toLowerCase();
  const [row] = await db.select().from(users).where(loginWhere(normalized)).limit(1);
  if (!row) {
    await dummyVerify(password, opts.cost);
    return null;
  }
  const parsed = parseHash(row.passwordHash);
  if (!parsed) {
    await dummyVerify(password, opts.cost);
    return null;
  }
  const ok = await verifyPassword(password, row.passwordHash);
  if (!ok || row.disabledAt !== null) return null;
  return { user: userFromRow(row), passwordHash: row.passwordHash };
}

/** Checks credentials. Unknown usernames still run scrypt so response time does not reveal accounts. */
export async function verifyLogin(
  db: Db,
  username: string,
  password: string,
  opts: ScryptOptions = {},
): Promise<User | null> {
  return (await verifyLoginWithHash(db, username, password, opts))?.user ?? null;
}

/** Checks a signed-in account's current password by id, returning the hash that was verified. */
export async function verifyPasswordById(
  db: Db,
  userId: string,
  password: string,
  opts: ScryptOptions = {},
): Promise<VerifiedLogin | null> {
  assertPasswordBytes(password);
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!row) {
    await dummyVerify(password, opts.cost);
    return null;
  }
  const parsed = parseHash(row.passwordHash);
  if (!parsed) {
    await dummyVerify(password, opts.cost);
    return null;
  }
  const ok = await verifyPassword(password, row.passwordHash);
  if (!ok || row.disabledAt !== null) return null;
  return { user: userFromRow(row), passwordHash: row.passwordHash };
}

export async function getUser(db: Db, id: string): Promise<User | null> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ? userFromRow(row) : null;
}
