import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { type Db, dbErrorCode, dbErrorConstraint } from "@taskboard/database";
import { sessions, users } from "@taskboard/database/schema";
import { asc, eq, sql } from "drizzle-orm";
import { ServiceError } from "./errors";

const DEFAULT_SCRYPT_N = 2 ** 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 1024;
const MAX_USERNAME_LENGTH = 50;

const DUMMY_SALT = Buffer.from("dummy-salt-for-timing-0000");

type UserRow = typeof users.$inferSelect;

/** A user as the rest of the app sees it; the password hash never leaves this module. */
export type User = Omit<UserRow, "passwordHash">;

export type BootstrapUserInput = { username: string; password: string };
export type CredentialUpdate = { username?: string; password?: string };
/** `cost` is the scrypt work factor N (a power of two); tests use 1024, production 32768. */
export type ScryptOptions = { cost?: number };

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

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    createdAt: row.createdAt,
  };
}

function requireUsername(username: string): string {
  const value = username.trim().toLowerCase();
  if (!value) throw new ServiceError("invalid", "username is required");
  if (value.length > MAX_USERNAME_LENGTH) {
    throw new ServiceError("invalid", `username must be at most ${MAX_USERNAME_LENGTH} characters`);
  }
  if (/[\s\p{Cc}]/u.test(value)) {
    throw new ServiceError("invalid", "username cannot contain spaces or control characters");
  }
  if (value.startsWith("token:")) {
    throw new ServiceError("invalid", 'username cannot start with "token:"');
  }
  if (value === "system") {
    throw new ServiceError("invalid", 'username cannot be "system"');
  }
  return value;
}

function assertPasswordBytes(password: string): void {
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    throw new ServiceError("invalid", `password must be at most ${MAX_PASSWORD_BYTES} bytes`);
  }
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

/** Whether the single account exists yet. */
export async function hasUser(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).limit(1);
  return row !== undefined;
}

/** Creates the single account only when no user exists yet. Returns it, or null when one exists. */
export async function bootstrapUser(
  db: Db,
  input: BootstrapUserInput,
  opts: ScryptOptions = {},
): Promise<User | null> {
  if (await hasUser(db)) return null;

  const username = requireUsername(input.username);
  const passwordHash = await hashPassword(input.password, opts.cost);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${BOOTSTRAP_LOCK_A}::int4, ${BOOTSTRAP_LOCK_B}::int4)`);
    const [existing] = await tx.select({ id: users.id }).from(users).limit(1);
    if (existing) return null;
    const [row] = await tx.insert(users).values({ id: randomUUID(), username, passwordHash }).returning();
    return toUser(row as UserRow);
  });
}

/** Every account, oldest first. */
export async function listUsers(db: Db): Promise<User[]> {
  const rows = await db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
  return rows.map(toUser);
}

/** Updates one account's username and/or password; a new password ends all of its existing sessions. */
export async function setUserCredentials(
  db: Db,
  userId: string,
  patch: CredentialUpdate,
  opts: ScryptOptions = {},
): Promise<User> {
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw new ServiceError("not_found", "user not found");

  const update: { username?: string; passwordHash?: string } = {};
  if (patch.username !== undefined) update.username = requireUsername(patch.username);
  if (patch.password !== undefined) update.passwordHash = await hashPassword(patch.password, opts.cost);
  if (update.username === undefined && update.passwordHash === undefined) return toUser(row);

  try {
    await db.transaction(async (tx) => {
      await tx.update(users).set(update).where(eq(users.id, row.id));
      if (update.passwordHash !== undefined) {
        await tx.delete(sessions).where(eq(sessions.userId, row.id));
      }
    });
  } catch (err) {
    if (dbErrorCode(err) === "23505" && dbErrorConstraint(err) === "users_username_unique") {
      throw new ServiceError("conflict", "That username is already taken");
    }
    throw err;
  }
  return toUser({
    ...row,
    username: update.username ?? row.username,
    passwordHash: update.passwordHash ?? row.passwordHash,
  });
}

export type VerifiedLogin = { user: User; passwordHash: string };

/** Checks credentials and also returns the password hash that was verified. */
export async function verifyLoginWithHash(
  db: Db,
  username: string,
  password: string,
  opts: ScryptOptions = {},
): Promise<VerifiedLogin | null> {
  assertPasswordBytes(password);
  const normalized = username.trim().toLowerCase();
  const [row] = await db.select().from(users).where(sql`lower(${users.username}) = ${normalized}`).limit(1);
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
  if (!ok) return null;
  return { user: toUser(row), passwordHash: row.passwordHash };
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

export async function getUser(db: Db, id: string): Promise<User | null> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row ? toUser(row) : null;
}
