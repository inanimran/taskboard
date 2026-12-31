import { randomUUID } from "node:crypto";
import {
  type Db,
  type FileStore,
  initializeAccount,
  listAllWorkspaces,
  type User,
  users,
} from "@taskboard/core";
import { useTestDb } from "@taskboard/database/testing";
import {
  addWorkspaceMember,
  bootstrapUser,
  hashPassword,
  type LoginThrottle,
  type UserRole,
} from "@taskboard/platform";
import { createApp } from "./app";
import { EventHub } from "./events";

process.env.TASKBOARD_SCRYPT_COST ??= "1024";

export const TEST_USER = { username: "alex", email: "alex@example.com", password: "correct horse" };

export async function setupApp(
  opts: {
    throttle?: LoginThrottle;
    addressNameThrottle?: LoginThrottle;
    nameThrottle?: LoginThrottle;
    accountThrottle?: LoginThrottle;
    linkThrottle?: LoginThrottle;
    linkFormThrottle?: LoginThrottle;
    trustProxy?: number;
    secureCookies?: boolean;
    corsOrigin?: string;
    webDist?: string;
    now?: () => Date;
    files?: FileStore;
  } = {},
) {
  const { db } = await useTestDb();
  const user = await bootstrapUser(db, TEST_USER);
  if (!user) throw new Error("test account was not created");
  const events = new EventHub();
  const app = await createApp({
    db,
    events,
    throttle: opts.throttle,
    addressNameThrottle: opts.addressNameThrottle,
    nameThrottle: opts.nameThrottle,
    accountThrottle: opts.accountThrottle,
    linkThrottle: opts.linkThrottle,
    linkFormThrottle: opts.linkFormThrottle,
    trustProxy: opts.trustProxy,
    secureCookies: opts.secureCookies,
    corsOrigin: opts.corsOrigin,
    webDist: opts.webDist,
    now: opts.now,
    ...(opts.files ? { files: opts.files } : {}),
  });

  async function login(
    username = TEST_USER.username,
    password = TEST_USER.password,
    headers: Record<string, string> = {},
  ) {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1", ...headers },
      body: JSON.stringify({ username, password }),
    });
    const setCookie = res.headers.get("set-cookie") ?? "";
    return { res, cookie: setCookie.split(";")[0] ?? "" };
  }

  return { db, events, app, login, user };
}

/** Where the workspace that setup made is served. */
export const WS = "/api/v1/workspaces/main";

export type NewLink = { kind: "invite"; role: string } | { kind: "reset"; userId: string };

/** Where a link of either kind is made, and what to send there. */
export function linkRequest(link: NewLink): [path: string, body: object] {
  return link.kind === "invite"
    ? [`${WS}/invites`, { role: link.role }]
    : ["/api/v1/server/reset-links", { userId: link.userId }];
}

/** The workspace that setup made. */
export async function workspaceIdOf(db: Db): Promise<string> {
  const [workspace] = await listAllWorkspaces(db);
  if (!workspace) throw new Error("workspace missing");
  return workspace.id;
}

/** Adds a second account with a real password hash so both accounts can sign in. */
export async function addAccount(
  db: Db,
  username: string,
  password: string,
  opts: { email?: string; role?: UserRole; disabled?: boolean; timezone?: string; now?: Date } = {},
): Promise<User> {
  const passwordHash = await hashPassword(password);
  const normalized = username.toLowerCase();
  const [row] = await db
    .insert(users)
    .values({
      id: randomUUID(),
      username: normalized,
      email: opts.email ?? `${normalized}@example.com`,
      passwordHash,
      role: opts.role ?? "member",
      disabledAt: opts.disabled ? new Date().toISOString() : null,
    })
    .returning();
  if (!row) throw new Error("test account was not created");
  const now = opts.now ?? new Date();
  const account = { userId: row.id, workspaceId: await workspaceIdOf(db) };
  await addWorkspaceMember(db, { ...account, role: row.role }, now);
  await initializeAccount(db, account, now, opts.timezone ? { timezone: opts.timezone } : {});
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    disabledAt: row.disabledAt,
    createdAt: row.createdAt,
  };
}

export async function setupSetupApp(
  opts: {
    setupCode?: string;
    setupThrottle?: LoginThrottle;
    setupCodeThrottle?: LoginThrottle;
    trustProxy?: number;
    now?: () => Date;
  } = {},
) {
  const { db } = await useTestDb();
  const events = new EventHub();
  const app = await createApp({
    db,
    events,
    setupCode: opts.setupCode ?? "ABCD-EFGH",
    setupThrottle: opts.setupThrottle,
    setupCodeThrottle: opts.setupCodeThrottle,
    trustProxy: opts.trustProxy,
    now: opts.now,
  });
  return { db, events, app };
}

export function sessionInit(
  cookie: string,
  method: string,
  body?: unknown,
  opts: { csrf?: boolean } = {},
): RequestInit {
  const headers: Record<string, string> = { Cookie: cookie };
  if (opts.csrf !== false && method !== "GET") headers["X-Taskboard"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

export async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Reads a stream until the server ends it; one that stays open runs into the test timeout. */
export async function readToEnd(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  while (!(await reader.read()).done);
}

/** Waits until every stream has left the hub; one that stays runs into the test timeout. */
export async function streamsClosed(events: EventHub): Promise<void> {
  while (events.size > 0) await new Promise((resolve) => setImmediate(resolve));
}
