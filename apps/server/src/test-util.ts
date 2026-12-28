import { randomUUID } from "node:crypto";
import { type Db, type User, users } from "@taskboard/core";
import { useTestDb } from "@taskboard/database/testing";
import { bootstrapUser, hashPassword, type LoginThrottle } from "@taskboard/platform";
import { createApp } from "./app";
import { EventHub } from "./events";

process.env.TASKBOARD_SCRYPT_COST ??= "1024";

export const TEST_USER = { username: "alex", password: "correct horse" };

export async function setupApp(
  opts: {
    throttle?: LoginThrottle;
    usernameThrottle?: LoginThrottle;
    accountThrottle?: LoginThrottle;
    trustProxy?: number;
    secureCookies?: boolean;
    corsOrigin?: string;
    webDist?: string;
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
    usernameThrottle: opts.usernameThrottle,
    accountThrottle: opts.accountThrottle,
    trustProxy: opts.trustProxy,
    secureCookies: opts.secureCookies,
    corsOrigin: opts.corsOrigin,
    webDist: opts.webDist,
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

/** Adds a second account with a real password hash so both accounts can sign in. */
export async function addAccount(db: Db, username: string, password: string): Promise<User> {
  const passwordHash = await hashPassword(password);
  const [row] = await db
    .insert(users)
    .values({ id: randomUUID(), username: username.toLowerCase(), passwordHash })
    .returning();
  if (!row) throw new Error("test account was not created");
  return { id: row.id, username: row.username, createdAt: row.createdAt };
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
