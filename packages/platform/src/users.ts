import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { sessions, type UserRole, users } from "@taskboard/database/schema";
import { asc, eq, or, sql } from "drizzle-orm";
import { lockAccessChange } from "./accessLocks";
import { initializePlatformAccount } from "./accountInit";
import { ServiceError } from "./errors";
import { revokeInvitesOf } from "./invites";
import { revokeResetLinksOf } from "./resetLinks";
import { canManageAccount, canManageMember, isDemotion } from "./roles";
import { createSession } from "./sessions";
import { normalizeTimezone } from "./timezone";
import { platformTransaction } from "./transaction";
import { lockAccess } from "./workspaceAccess";
import { addWorkspaceMember, createFirstWorkspace } from "./workspaces";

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

export type BootstrapUserInput = {
  username: string;
  email: string;
  password: string;
  timezone?: string;
  /** Name of the workspace that comes with the first account. */
  workspaceName?: string;
};
/** `serverRole` is the role on the server, a member without it; `workspace.role` the one in the workspace. */
export type CreateUserInput = {
  username: string;
  email: string;
  password: string;
  serverRole?: string;
  /** Without one the account is in no workspace, for example to make it the owner of a new one. */
  workspace?: { id: string; role: string };
};
export type CredentialUpdate = { username?: string; email?: string; password?: string };
export type AdminUserPatch = {
  /** The role on the server. */
  role?: string;
  disabled?: boolean;
  username?: string;
  email?: string;
};
/** `cost` is the scrypt work factor N (a power of two); tests use 1024, production 32768. */
export type ScryptOptions = { cost?: number };
export type UserWriteOptions = ScryptOptions & { now?: Date };
export type CredentialWriteOptions = UserWriteOptions & {
  /** For HTTP account changes: checks the account is still enabled and the verified password hash. */
  expectedPasswordHash?: string;
};
export type AdminWriteOptions = UserWriteOptions & { actorId: string };
/** `local` is only for the local recovery CLI, which already has database access. */
export type AdminUpdateOptions = AdminWriteOptions & { local?: boolean };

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

/** The same for a workspace, with the roles both people have in it. */
export function assertCanManageMember(actorRole: UserRole, targetRole: UserRole | null): void {
  if (!canManageMember(actorRole, targetRole)) {
    throw new ServiceError("forbidden", manageRefusal(actorRole, targetRole));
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

/**
 * Records account activity at most once a minute, so it stays after sessions are deleted. Callers
 * that already read the account pass its `lastActiveAt` so no UPDATE is sent before a minute has
 * passed. A row locked by another write is skipped rather than waited for.
 */
export async function touchUserActivity(
  db: Db,
  userId: string,
  now: Date,
  lastActiveAt?: string | null,
): Promise<void> {
  if (lastActiveAt !== undefined && lastActiveAt !== null) {
    const elapsed = now.getTime() - Date.parse(lastActiveAt);
    if (Number.isFinite(elapsed) && elapsed < LAST_ACTIVE_THROTTLE_MS) return;
  }
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - LAST_ACTIVE_THROTTLE_MS).toISOString();
  await db.execute(sql`
    update users
    set last_active_at = ${nowIso}
    where id = ${userId}
      and (last_active_at is null or last_active_at <= ${cutoff})
      and id in (select id from users where id = ${userId} for no key update skip locked)
  `);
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
  if (["system", "me", "unassigned", "none", "owner"].includes(value)) {
    throw new ServiceError("invalid", `username cannot be "${value}"`);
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

/**
 * A name or email somebody else has, for people who may not know which accounts there are. It does
 * not say which of the two it was; callers count these, so trying them out leads nowhere.
 */
export class NameNotFreeError extends ServiceError {
  constructor(hint = "") {
    super("conflict", `That username or email can't be used.${hint}`);
    this.name = "NameNotFreeError";
  }
}

/** Whether the database refused an account because its username or email is in use. */
export function isNameTaken(err: unknown): boolean {
  const constraint = dbErrorCode(err) === "23505" ? dbErrorConstraint(err) : undefined;
  return constraint === "users_username_unique" || constraint === "users_email_unique";
}

/** Says exactly what is taken: only for who sees all accounts anyway. */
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
): Promise<{ username: string; email: string; passwordHash: string; timezone: string | null } | null> {
  if (await hasUser(db)) return null;
  const username = validateUsername(input.username);
  const email = validateEmail(input.email);
  let timezone: string | null = null;
  if (input.timezone !== undefined) {
    timezone = normalizeTimezone(input.timezone);
    if (!timezone) throw new ServiceError("invalid", "Unknown timezone");
  }
  const passwordHash = await hashPassword(input.password, opts.cost);
  return { username, email, passwordHash, timezone };
}

/** Creates the first owner only when no user exists yet. Returns it, or null when one exists. */
export async function bootstrapUser(
  db: Db,
  input: BootstrapUserInput,
  opts: ScryptOptions & { now?: Date } = {},
): Promise<User | null> {
  const prepared = await preparedBootstrap(db, input, opts);
  if (!prepared) return null;
  const { username, email, passwordHash, timezone } = prepared;
  const now = opts.now ?? new Date();

  return platformTransaction(db, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${BOOTSTRAP_LOCK_A}::int4, ${BOOTSTRAP_LOCK_B}::int4)`);
    const [existing] = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing) return null;
    const [row] = await tx
      .insert(users)
      .values({ id: randomUUID(), username, email, passwordHash, role: "owner" })
      .returning();
    if (!row) throw new ServiceError("not_found", "user not found");
    const txDb = tx as unknown as Db;
    const workspaceId = await createFirstWorkspace(
      txDb,
      { ownerId: row.id, ...(input.workspaceName === undefined ? {} : { name: input.workspaceName }) },
      now,
    );
    await initializePlatformAccount(txDb, { userId: row.id, workspaceId }, now, {
      timezone,
      firstShared: timezone !== null,
    });
    return userFromRow(row);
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
  const { username, email, passwordHash, timezone } = prepared;

  return platformTransaction(db, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${BOOTSTRAP_LOCK_A}::int4, ${BOOTSTRAP_LOCK_B}::int4)`);
    const [existing] = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing) return null;
    const [row] = await tx
      .insert(users)
      .values({ id: randomUUID(), username, email, passwordHash, role: "owner" })
      .returning();
    if (!row) throw new ServiceError("not_found", "user not found");
    const txDb = tx as unknown as Db;
    const workspaceId = await createFirstWorkspace(
      txDb,
      { ownerId: row.id, ...(input.workspaceName === undefined ? {} : { name: input.workspaceName }) },
      now,
    );
    await initializePlatformAccount(txDb, { userId: row.id, workspaceId }, now, {
      timezone,
      firstShared: timezone !== null,
    });
    const sessionToken = await createSession(txDb, row.id, { now });
    return { user: userFromRow(row), sessionToken };
  });
}

/**
 * Creates an account as somebody who manages accounts on the server. Putting it in a workspace also
 * takes the right to manage people with that role there.
 */
export async function createUser(db: Db, input: CreateUserInput, opts: AdminWriteOptions): Promise<User> {
  const username = validateUsername(input.username);
  const email = validateEmail(input.email);
  const role = input.workspace ? validateRole(input.workspace.role) : null;
  const serverRole = validateRole(input.serverRole ?? "member");
  const passwordHash = await hashPassword(input.password, opts.cost);
  try {
    return await platformTransaction(db, async (tx) => {
      const txDb = tx as unknown as Db;
      const actor = actorOf(await lockUsers(txDb, [opts.actorId]), opts.actorId);
      assertCanManage(actor, "member");
      assertCanManage(actor, serverRole);
      const workspaceId = input.workspace?.id ?? null;
      if (workspaceId !== null) {
        const { actorRole } = await lockAccess(txDb, { workspaceId, actorId: actor.id });
        assertCanManageMember(actorRole, role);
      }
      const [row] = await tx
        .insert(users)
        .values({ id: randomUUID(), username, email, passwordHash, role: serverRole })
        .returning();
      if (!row) throw new ServiceError("not_found", "user not found");
      const now = opts.now ?? new Date();
      if (workspaceId !== null && role) {
        await addWorkspaceMember(txDb, { workspaceId, userId: row.id, role }, now);
      }
      await initializePlatformAccount(txDb, { userId: row.id, workspaceId }, now, { timezone: null });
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

/** Every account with its stored last activity, oldest first, for the server's owner and admins. */
export async function listAccounts(db: Db, actorId: string): Promise<UserWithActivity[]> {
  const actor = await getUser(db, actorId);
  if (!actor || actor.disabledAt !== null) throw new ServiceError("forbidden", "Only an admin can do that");
  assertCanManage(actor, "member");
  const rows = await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
  return rows.map((row) => ({ ...userFromRow(row), lastActivityAt: row.lastActiveAt }));
}

/** One account with its last activity, for whoever manages it; the caller has checked that. */
export async function getAccount(db: Db, id: string): Promise<UserWithActivity | null> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ? { ...userFromRow(row), lastActivityAt: row.lastActiveAt } : null;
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
      if (opts.expectedPasswordHash !== undefined) {
        if (row.disabledAt !== null) {
          throw new ServiceError("invalid_credentials", "Sign in again to continue");
        }
        if (row.passwordHash !== opts.expectedPasswordHash) {
          throw new ServiceError("invalid_credentials", "Current password is incorrect");
        }
      }
      if (update.username === undefined && update.email === undefined && update.passwordHash === undefined) {
        return userFromRow(row);
      }
      await tx.update(users).set(update).where(eq(users.id, row.id));
      if (update.passwordHash !== undefined) {
        await tx.delete(sessions).where(eq(sessions.userId, row.id));
        await revokeResetLinksOf(tx, row.id, nowIso);
      }
      return userFromRow({
        ...row,
        username: update.username ?? row.username,
        email: update.email ?? row.email,
        passwordHash: update.passwordHash ?? row.passwordHash,
      });
    });
  } catch (err) {
    if (opts.expectedPasswordHash !== undefined && isNameTaken(err)) throw new NameNotFreeError();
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
    // First, so that nobody without the right learns whether an account exists.
    assertCanManage(actor, "member");
    const target = locked.get(userId);
    if (!target) throw new ServiceError("not_found", "user not found");
    assertCanManage(actor, target.role);
    await tx.update(users).set({ passwordHash }).where(eq(users.id, target.id));
    await tx.delete(sessions).where(eq(sessions.userId, target.id));
    await revokeResetLinksOf(tx, target.id, nowIso);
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
 * Changes an account below the acting manager on the server: its server role, enabled state, username
 * or email. Roles in workspaces stay as they are. Locks both user rows in id order so a just-demoted or disabled actor cannot finish a change.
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
      if (patch.disabled === true) await lockAccessChange(txDb, { userIds: [userId] });
      const locked = await lockUsers(txDb, [opts.actorId, userId]);
      const actor = opts.local ? null : actorOf(locked, opts.actorId);
      // First, so that nobody without the right learns whether an account exists.
      if (actor && userId !== actor.id) assertCanManage(actor, "member");
      const target = locked.get(userId);
      if (!target) throw new ServiceError("not_found", "user not found");
      if (actor) {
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
      const now = opts.now ?? new Date();
      if (patch.disabled === true) {
        await tx.delete(sessions).where(eq(sessions.userId, target.id));
        await revokeInvitesOf(txDb, target.id, now);
      }
      if (patch.disabled === true || roleChanged) {
        const made = patch.disabled === true || isDemotion(target.role, nextRole);
        await revokeResetLinksOf(txDb, target.id, nowIso, { made });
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

/**
 * The throttle key for what somebody typed to sign in. It does not look the account up: a limit that a
 * username shared with an email would tell a stranger that the two are the same person, and one that
 * only accounts had would tell which of them exist.
 */
export function loginThrottleKey(identifier: string): string {
  return createHash("sha256").update(identifier.trim().toLowerCase()).digest("hex");
}

export type VerifiedLogin = { user: User; passwordHash: string };

/** The one password check: unknown or unreadable accounts still run scrypt for constant timing. */
async function checkPassword(
  row: UserRow | undefined,
  password: string,
  cost?: number,
): Promise<VerifiedLogin | null> {
  if (!row || !parseHash(row.passwordHash)) {
    await dummyVerify(password, cost);
    return null;
  }
  const ok = await verifyPassword(password, row.passwordHash);
  if (!ok || row.disabledAt !== null) return null;
  return { user: userFromRow(row), passwordHash: row.passwordHash };
}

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
  return await checkPassword(row, password, opts.cost);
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
  return await checkPassword(row, password, opts.cost);
}

export async function getUser(db: Db, id: string): Promise<User | null> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ? userFromRow(row) : null;
}
