import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { addWorkspaceMember, createApiToken, createSession, type UserRole } from "@taskboard/platform";
import { describe, expect, it } from "vitest";
import { addAccount, json, sessionInit, setupApp, setupSetupApp, WS, workspaceIdOf } from "./test-util";

type App = Awaited<ReturnType<typeof setupApp>>["app"];
type Db = Awaited<ReturnType<typeof setupApp>>["db"];

type Actor = {
  name: string;
  kind: "session" | "key";
  cookie?: string;
  token?: string;
  userId: string;
  role: UserRole;
  disabled?: boolean;
};

type Target = { id: string; username: string; role: UserRole };

async function signIn(app: App, username: string, password: string) {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status, `sign in ${username}`).toBe(200);
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

function requestInit(actor: Actor, method: string, body?: unknown): RequestInit {
  if (actor.kind === "key") {
    const headers: Record<string, string> = { Authorization: `Bearer ${actor.token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
  }
  return sessionInit(actor.cookie ?? "", method, body);
}

function canManageExpected(actorRole: UserRole | null, targetRole: UserRole | null): boolean {
  if (!actorRole || !targetRole) return false;
  if (actorRole === "owner") return targetRole === "admin" || targetRole === "member";
  if (actorRole === "admin") return targetRole === "member";
  return false;
}

const ACTIONS = [
  "change username",
  "change email",
  "change role to member",
  "change server role to member",
  "disable",
  "enable",
  "set password",
  "make reset link",
  "make admin",
  "make server admin",
  "create account",
  "invite",
  "revoke link",
  "list links",
  "list keys",
  "revoke key",
  "delete comment",
  "default stages",
] as const;
type Action = (typeof ACTIONS)[number];
const TARGETS = ["owner", "other admin", "member", "self"] as const;
type TargetName = (typeof TARGETS)[number];

function expectedStatus(actor: Actor, target: Target, action: Action): number {
  if (actor.disabled) return 401;
  if (actor.kind === "key") return 403;
  const role = actor.role;
  const targetRole = target.role;
  const sameUser = actor.userId === target.id;
  switch (action) {
    case "change username":
    case "change email":
    case "change role to member":
    case "change server role to member":
    case "disable":
    case "enable":
    case "set password":
      return canManageExpected(role, targetRole) ? 200 : 403;
    case "revoke link":
      return canManageExpected(role, targetRole) ? 204 : 403;
    case "make reset link":
      return canManageExpected(role, targetRole) ? 201 : 403;
    case "make admin":
    case "make server admin":
      return canManageExpected(role, targetRole) && canManageExpected(role, "admin") ? 200 : 403;
    case "create account":
    case "invite":
      return canManageExpected(role, targetRole) ? 201 : 403;
    case "list links":
    case "list keys":
    case "default stages":
      return role === "owner" || role === "admin" ? 200 : 403;
    case "revoke key":
      return sameUser ? 204 : canManageExpected(role, targetRole) ? 204 : 403;
    case "delete comment":
      return sameUser ? 204 : canManageExpected(role, targetRole) ? 204 : 403;
  }
}

async function rolesFixture() {
  const { app, db, login, user: owner } = await setupApp();
  const workspaceId = await workspaceIdOf(db);
  const admin = await addAccount(db, "admin", "admin password", { role: "admin" });
  const otherAdmin = await addAccount(db, "other-admin", "other-admin password", {
    role: "admin",
  });
  const member = await addAccount(db, "member", "member password", { role: "member" });
  const demoted = await addAccount(db, "demoted", "demoted password", { role: "admin" });
  const disabled = await addAccount(db, "disabled", "disabled password", {
    role: "admin",
    disabled: true,
  });
  const ownerCookie = (await login()).cookie;
  const adminCookie = await signIn(app, "admin", "admin password");
  const memberCookie = await signIn(app, "member", "member password");
  const demotedCookie = await signIn(app, "demoted", "demoted password");
  const demoteRes = await app.request(
    `/api/v1/workspaces/main/members/${demoted.id}`,
    sessionInit(ownerCookie, "PATCH", { role: "member" }),
  );
  expect(demoteRes.status).toBe(200);
  expect(
    (
      await app.request(
        `/api/v1/server/accounts/${demoted.id}`,
        sessionInit(ownerCookie, "PATCH", { serverRole: "member" }),
      )
    ).status,
  ).toBe(200);
  const disabledSession = await createSession(db, disabled.id, { now: new Date() });
  const ownerKey = (await createApiToken(db, { userId: owner.id, workspaceId }, "owner-key", new Date()))
    .token;
  const adminKey = (await createApiToken(db, { userId: admin.id, workspaceId }, "admin-key", new Date()))
    .token;
  const memberKey = (await createApiToken(db, { userId: member.id, workspaceId }, "member-key", new Date()))
    .token;
  const actors: Actor[] = [
    { name: "owner", kind: "session", cookie: ownerCookie, userId: owner.id, role: "owner" },
    { name: "admin", kind: "session", cookie: adminCookie, userId: admin.id, role: "admin" },
    { name: "member", kind: "session", cookie: memberCookie, userId: member.id, role: "member" },
    {
      name: "disabled admin",
      kind: "session",
      cookie: `tb_session=${disabledSession}`,
      userId: disabled.id,
      role: "admin",
      disabled: true,
    },
    {
      name: "just demoted admin",
      kind: "session",
      cookie: demotedCookie,
      userId: demoted.id,
      role: "member",
    },
    { name: "owner key", kind: "key", token: ownerKey, userId: owner.id, role: "owner" },
    { name: "admin key", kind: "key", token: adminKey, userId: admin.id, role: "admin" },
    { name: "member key", kind: "key", token: memberKey, userId: member.id, role: "member" },
  ];
  const names = new Map<string, string>([
    [owner.id, owner.username],
    [admin.id, admin.username],
    [otherAdmin.id, otherAdmin.username],
    [member.id, member.username],
    [demoted.id, demoted.username],
    [disabled.id, disabled.username],
  ]);
  const boardId = "roles-board";
  const taskId = "roles-task";
  await db.insert(schema.boards).values({ workspaceId, id: boardId, name: "Roles", key: "RLS" });
  await db.insert(schema.tasks).values({ workspaceId, id: taskId, number: 1, boardId, title: "Role task" });
  return {
    app,
    db,
    owner,
    admin,
    otherAdmin,
    member,
    actors,
    names,
    ownerCookie,
    adminCookie,
    memberCookie,
    taskId,
    workspaceId,
  };
}

let sequence = 0;

async function rawTarget(db: Db, role: UserRole): Promise<Target> {
  const n = ++sequence;
  const id = randomUUID();
  const username = `target-${n}`;
  const email = `target-${n}@example.com`;
  await db.insert(schema.users).values({ id, username, email, passwordHash: "unused", role });
  await addWorkspaceMember(db, { workspaceId: await workspaceIdOf(db), userId: id, role }, new Date());
  return { id, username, role };
}

async function targetFor(
  fixture: Awaited<ReturnType<typeof rolesFixture>>,
  actor: Actor,
  targetName: TargetName,
): Promise<Target> {
  if (targetName === "owner") {
    return { id: fixture.owner.id, username: fixture.owner.username, role: "owner" };
  }
  if (targetName === "other admin") return await rawTarget(fixture.db, "admin");
  if (targetName === "member") return await rawTarget(fixture.db, "member");
  return {
    id: actor.userId,
    username: fixture.names.get(actor.userId) ?? "self",
    role: actor.role,
  };
}

async function actionRequest(
  fixture: Awaited<ReturnType<typeof rolesFixture>>,
  actor: Actor,
  target: Target,
  action: Action,
): Promise<RequestInit> {
  const n = ++sequence;
  switch (action) {
    case "change username":
      return requestInit(actor, "PATCH", { username: `renamed-${n}` });
    case "change email":
      return requestInit(actor, "PATCH", { email: `renamed-${n}@example.com` });
    case "change role to member":
      return requestInit(actor, "PATCH", { role: "member" });
    case "change server role to member":
      return requestInit(actor, "PATCH", { serverRole: "member" });
    case "make server admin":
      return requestInit(actor, "PATCH", { serverRole: "admin" });
    case "disable":
      return requestInit(actor, "PATCH", { disabled: true });
    case "enable":
      return requestInit(actor, "PATCH", { disabled: false });
    case "set password":
      return requestInit(actor, "POST", { password: "new password 123" });
    case "make reset link":
      return requestInit(actor, "POST", { userId: target.id });
    case "make admin":
      return requestInit(actor, "PATCH", { role: "admin" });
    case "create account":
      return requestInit(actor, "POST", {
        username: `created-${n}`,
        email: `created-${n}@example.com`,
        password: "password123",
        workspace: "main",
        role: target.role,
      });
    case "invite":
      return requestInit(actor, "POST", { role: target.role });
    case "list links":
      return requestInit(actor, "GET");
    case "list keys":
      return requestInit(actor, "GET");
    case "revoke link": {
      const linkId = randomUUID();
      await fixture.db.insert(schema.passwordResetLinks).values({
        id: linkId,
        tokenHash: randomUUID(),
        userId: target.id,
        createdByUserId: fixture.owner.id,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      });
      return {
        ...requestInit(actor, "DELETE"),
        // path is built by the caller from the stored id
        headers: { ...(requestInit(actor, "DELETE").headers as Record<string, string>), "x-link-id": linkId },
      };
    }
    case "revoke key": {
      const keyId = randomUUID();
      await fixture.db.insert(schema.apiTokens).values({
        workspaceId: fixture.workspaceId,
        id: keyId,
        userId: target.id,
        name: `key-${n}`,
        tokenHash: randomUUID(),
        prefix: "prefix00",
      });
      return {
        ...requestInit(actor, "DELETE"),
        headers: {
          ...(requestInit(actor, "DELETE").headers as Record<string, string>),
          "x-key-id": keyId,
        },
      };
    }
    case "delete comment": {
      const commentId = randomUUID();
      await fixture.db.insert(schema.taskComments).values({
        workspaceId: fixture.workspaceId,
        id: commentId,
        taskId: fixture.taskId,
        body: "role comment",
        authorLabel: target.username,
        authorUserId: target.id,
      });
      return {
        ...requestInit(actor, "DELETE"),
        headers: {
          ...(requestInit(actor, "DELETE").headers as Record<string, string>),
          "x-comment-id": commentId,
        },
      };
    }
    case "default stages":
      return requestInit(actor, "PATCH", { shared: { defaultStages: [{ name: "Todo", color: null }] } });
  }
}

function actionPath(action: Action, target: Target, init: RequestInit): string {
  const headers = init.headers as Record<string, string> | undefined;
  switch (action) {
    case "create account":
      return "/api/v1/server/accounts";
    case "invite":
    case "list links":
      return `${WS}/invites`;
    case "make reset link":
      return "/api/v1/server/reset-links";
    case "list keys":
      return `${WS}/tokens?all=true`;
    case "revoke link":
      return `/api/v1/server/reset-links/${headers?.["x-link-id"]}`;
    case "revoke key":
      return `${WS}/tokens/${headers?.["x-key-id"]}`;
    case "delete comment":
      return `${WS}/comments/${headers?.["x-comment-id"]}`;
    case "set password":
      return `/api/v1/server/accounts/${target.id}/password`;
    case "default stages":
      return `${WS}/settings`;
    case "change role to member":
    case "make admin":
      return `${WS}/members/${target.id}`;
    default:
      return `/api/v1/server/accounts/${target.id}`;
  }
}

describe("role permission table", () => {
  it("allows exactly the accounts below the actor for every actor, target and action", async () => {
    const fixture = await rolesFixture();
    for (const actor of fixture.actors) {
      for (const targetName of TARGETS) {
        for (const action of ACTIONS) {
          const target = await targetFor(fixture, actor, targetName);
          const init = await actionRequest(fixture, actor, target, action);
          const path = actionPath(action, target, init);
          const headers = { ...(init.headers as Record<string, string>) };
          delete headers["x-link-id"];
          delete headers["x-key-id"];
          delete headers["x-comment-id"];
          const res = await fixture.app.request(path, { ...init, headers });
          expect(res.status, `${actor.name} -> ${targetName} (${target.role}) ${action}`).toBe(
            expectedStatus(actor, target, action),
          );
        }
      }
    }
  }, 120_000);
});

/** Changes somebody's role here and on the server, which are two things; both have to work. */
async function setBothRoles(
  { app, ownerCookie }: Awaited<ReturnType<typeof rolesFixture>>,
  id: string,
  role: "admin" | "member",
): Promise<Response> {
  const here = await app.request(`${WS}/members/${id}`, sessionInit(ownerCookie, "PATCH", { role }));
  if (here.status !== 200) return here;
  return await app.request(
    `/api/v1/server/accounts/${id}`,
    sessionInit(ownerCookie, "PATCH", { serverRole: role }),
  );
}

describe("role details and races", () => {
  it("shows details to owner and admin sessions, and public fields to everybody else", async () => {
    const fixture = await rolesFixture();
    for (const actor of fixture.actors) {
      const res = await fixture.app.request(`${WS}/members`, requestInit(actor, "GET"));
      if (actor.disabled) {
        expect(res.status).toBe(401);
        continue;
      }
      expect(res.status).toBe(200);
      const users = await json<Array<Record<string, unknown>>>(res);
      const detailed = actor.kind === "session" && (actor.role === "owner" || actor.role === "admin");
      for (const user of users) {
        if (detailed) {
          expect(user).toMatchObject({
            id: expect.any(String),
            username: expect.any(String),
            disabled: expect.any(Boolean),
            email: expect.any(String),
            role: expect.any(String),
            createdAt: expect.any(String),
          });
          expect(user).toHaveProperty("lastActivityAt");
        } else {
          expect(Object.keys(user).sort()).toEqual(["disabled", "id", "username"]);
        }
      }
    }
  });

  it("refuses a missing link to members and managers who could not remove it", async () => {
    const fixture = await rolesFixture();
    expect(
      (
        await fixture.app.request(
          "/api/v1/workspaces/main/invites/not-a-link",
          sessionInit(fixture.memberCookie, "DELETE"),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fixture.app.request(
          "/api/v1/workspaces/main/invites/not-a-link",
          sessionInit(fixture.ownerCookie, "DELETE"),
        )
      ).status,
    ).toBe(404);
  });

  it("filters all keys and links to the accounts an owner or admin may manage", async () => {
    const fixture = await rolesFixture();
    const ownerToken = await createApiToken(
      fixture.db,
      { userId: fixture.owner.id, workspaceId: fixture.workspaceId },
      "own",
      new Date(),
    );
    const adminToken = await createApiToken(
      fixture.db,
      { userId: fixture.admin.id, workspaceId: fixture.workspaceId },
      "own",
      new Date(),
    );
    const otherAdminToken = await createApiToken(
      fixture.db,
      { userId: fixture.otherAdmin.id, workspaceId: fixture.workspaceId },
      "own",
      new Date(),
    );
    const memberToken = await createApiToken(
      fixture.db,
      { userId: fixture.member.id, workspaceId: fixture.workspaceId },
      "own",
      new Date(),
    );
    const ownerKeys = await json<Array<{ id: string; username: string }>>(
      await fixture.app.request("/api/v1/workspaces/main/tokens?all=true", {
        headers: { Cookie: fixture.ownerCookie },
      }),
    );
    expect(ownerKeys.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        ownerToken.record.id,
        adminToken.record.id,
        otherAdminToken.record.id,
        memberToken.record.id,
      ]),
    );
    const adminKeys = await json<Array<{ id: string; username: string }>>(
      await fixture.app.request("/api/v1/workspaces/main/tokens?all=true", {
        headers: { Cookie: fixture.adminCookie },
      }),
    );
    expect(adminKeys.map((item) => item.id)).toEqual(
      expect.arrayContaining([adminToken.record.id, memberToken.record.id]),
    );
    expect(adminKeys.map((item) => item.id)).not.toContain(ownerToken.record.id);
    expect(adminKeys.map((item) => item.id)).not.toContain(otherAdminToken.record.id);

    const inviteAdmin = await json<{ link: { id: string } }>(
      await fixture.app.request(
        "/api/v1/workspaces/main/invites",
        sessionInit(fixture.ownerCookie, "POST", { role: "admin" }),
      ),
    );
    const inviteMember = await json<{ link: { id: string } }>(
      await fixture.app.request(
        "/api/v1/workspaces/main/invites",
        sessionInit(fixture.adminCookie, "POST", { role: "member" }),
      ),
    );
    const resetAdmin = await json<{ link: { id: string } }>(
      await fixture.app.request(
        "/api/v1/server/reset-links",
        sessionInit(fixture.ownerCookie, "POST", { userId: fixture.otherAdmin.id }),
      ),
    );
    const resetMember = await json<{ link: { id: string } }>(
      await fixture.app.request(
        "/api/v1/server/reset-links",
        sessionInit(fixture.adminCookie, "POST", { userId: fixture.member.id }),
      ),
    );
    const linksOf = async (cookie: string) => {
      const [invites, resets] = await Promise.all(
        [`${WS}/invites`, "/api/v1/server/reset-links"].map(async (path) =>
          json<Array<{ id: string }>>(await fixture.app.request(path, { headers: { Cookie: cookie } })),
        ),
      );
      return [...(invites ?? []), ...(resets ?? [])];
    };
    const ownerLinks = await linksOf(fixture.ownerCookie);
    expect(ownerLinks.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        inviteAdmin.link.id,
        inviteMember.link.id,
        resetAdmin.link.id,
        resetMember.link.id,
      ]),
    );
    const adminLinks = await linksOf(fixture.adminCookie);
    expect(adminLinks.map((item) => item.id).sort()).toEqual(
      [inviteMember.link.id, resetMember.link.id].sort(),
    );
    expect(
      (
        await fixture.app.request("/api/v1/workspaces/main/tokens?all=true", {
          headers: { Cookie: fixture.memberCookie },
        })
      ).status,
    ).toBe(403);
  });

  it("does not let an admin's request finish after demotion against each write", async () => {
    const fixture = await rolesFixture();
    const actions: Array<{ name: string; statuses: number[]; run: () => Promise<Response> }> = [
      {
        name: "create user",
        statuses: [201, 403],
        run: async () => {
          const n = ++sequence;
          return await fixture.app.request(
            "/api/v1/server/accounts",
            sessionInit(fixture.adminCookie, "POST", {
              username: `race-user-${n}`,
              email: `race-user-${n}@example.com`,
              password: "password123",
              workspace: "main",
              role: "member",
            }),
          );
        },
      },
      {
        name: "update member",
        statuses: [200, 403],
        run: async () => {
          const target = await rawTarget(fixture.db, "member");
          return await fixture.app.request(
            `/api/v1/server/accounts/${target.id}`,
            sessionInit(fixture.adminCookie, "PATCH", { username: `changed-${++sequence}` }),
          );
        },
      },
      {
        name: "set password",
        statuses: [200, 403],
        run: async () => {
          const target = await rawTarget(fixture.db, "member");
          return await fixture.app.request(
            `/api/v1/server/accounts/${target.id}/password`,
            sessionInit(fixture.adminCookie, "POST", { password: "new password 123" }),
          );
        },
      },
      {
        name: "create link",
        statuses: [201, 403],
        run: async () =>
          await fixture.app.request(
            "/api/v1/workspaces/main/invites",
            sessionInit(fixture.adminCookie, "POST", { role: "member" }),
          ),
      },
      {
        name: "revoke link",
        statuses: [204, 403],
        run: async () => {
          const target = await rawTarget(fixture.db, "member");
          const linkId = randomUUID();
          await fixture.db.insert(schema.passwordResetLinks).values({
            id: linkId,
            tokenHash: randomUUID(),
            userId: target.id,
            createdByUserId: fixture.owner.id,
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          });
          return await fixture.app.request(
            `/api/v1/server/reset-links/${linkId}`,
            sessionInit(fixture.adminCookie, "DELETE"),
          );
        },
      },
      {
        name: "revoke key",
        statuses: [204, 403],
        run: async () => {
          const target = await rawTarget(fixture.db, "member");
          const token = await createApiToken(
            fixture.db,
            { userId: target.id, workspaceId: fixture.workspaceId },
            `race-key-${++sequence}`,
            new Date(),
          );
          return await fixture.app.request(
            `/api/v1/workspaces/main/tokens/${token.record.id}`,
            sessionInit(fixture.adminCookie, "DELETE"),
          );
        },
      },
      {
        name: "delete comment",
        statuses: [204, 403],
        run: async () => {
          const target = await rawTarget(fixture.db, "member");
          const commentId = randomUUID();
          await fixture.db.insert(schema.taskComments).values({
            workspaceId: fixture.workspaceId,
            id: commentId,
            taskId: fixture.taskId,
            body: "race comment",
            authorLabel: target.username,
            authorUserId: target.id,
          });
          return await fixture.app.request(
            `/api/v1/workspaces/main/comments/${commentId}`,
            sessionInit(fixture.adminCookie, "DELETE"),
          );
        },
      },
    ];
    for (const action of actions) {
      for (let round = 0; round < 10; round++) {
        const promoted = await setBothRoles(fixture, fixture.admin.id, "admin");
        expect(promoted.status).toBe(200);
        const [write, demoted] = await Promise.all([
          action.run(),
          setBothRoles(fixture, fixture.admin.id, "member"),
        ]);
        expect(demoted.status, `${action.name} demote ${round}`).toBe(200);
        expect(action.statuses, `${action.name} round ${round}`).toContain(write.status);
      }
    }
  }, 60_000);

  it("keeps an admin out when the target is promoted at the same time", async () => {
    const fixture = await rolesFixture();
    const target = await rawTarget(fixture.db, "member");
    for (let round = 0; round < 20; round++) {
      await setBothRoles(fixture, target.id, "member");
      const [changed, promoted] = await Promise.all([
        fixture.app.request(
          `/api/v1/server/accounts/${target.id}`,
          sessionInit(fixture.adminCookie, "PATCH", { username: `promoted-${++sequence}` }),
        ),
        setBothRoles(fixture, target.id, "admin"),
      ]);
      expect(promoted.status, `promote round ${round}`).toBe(200);
      expect([200, 403], `admin change round ${round}`).toContain(changed.status);
      const [row] = (await fixture.db.select().from(schema.users)).filter((user) => user.id === target.id);
      expect(row?.role).toBe("admin");
    }
  }, 30_000);

  it("creates one owner when two setup requests insert at once", async () => {
    const { app, db } = await setupSetupApp({ setupCode: "ABCD-EFGH" });
    const post = (username: string) =>
      app.request("/api/v1/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
        body: JSON.stringify({
          code: "ABCD-EFGH",
          username,
          email: `${username}@example.com`,
          password: "correct horse",
        }),
      });
    const results = await Promise.all([post("alex"), post("other")]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    const rows = await db.select().from(schema.users);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.role).toBe("owner");
  });
  it("gives members 403 and managers 404 for unknown account ids", async () => {
    const fixture = await rolesFixture();
    const missing = randomUUID();
    expect(
      (
        await fixture.app.request(
          `/api/v1/server/accounts/${missing}`,
          sessionInit(fixture.memberCookie, "PATCH", { username: "x" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fixture.app.request(
          `/api/v1/server/accounts/${missing}/password`,
          sessionInit(fixture.memberCookie, "POST", { password: "password123" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fixture.app.request(
          `/api/v1/server/accounts/${missing}`,
          sessionInit(fixture.adminCookie, "PATCH", { username: "x" }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await fixture.app.request(
          `/api/v1/server/accounts/${missing}/password`,
          sessionInit(fixture.ownerCookie, "POST", { password: "password123" }),
        )
      ).status,
    ).toBe(404);
  });

  it("deletes comments while target roles are patched over 30 rounds without deadlocks or 5xx", async () => {
    const fixture = await rolesFixture();
    for (let round = 0; round < 30; round++) {
      const target = await rawTarget(fixture.db, "member");
      const commentId = randomUUID();
      await fixture.db.insert(schema.taskComments).values({
        workspaceId: fixture.workspaceId,
        id: commentId,
        taskId: fixture.taskId,
        body: "race comment",
        authorLabel: target.username,
        authorUserId: target.id,
      });
      const [deleted, promoted] = await Promise.all([
        fixture.app.request(
          `/api/v1/workspaces/main/comments/${commentId}`,
          sessionInit(fixture.adminCookie, "DELETE"),
        ),
        setBothRoles(fixture, target.id, "admin"),
      ]);
      expect(promoted.status, `promote ${round}`).toBe(200);
      expect([204, 403], `delete ${round}`).toContain(deleted.status);
      expect(deleted.status, `delete 5xx ${round}`).toBeLessThan(500);
      const demoted = await setBothRoles(fixture, target.id, "member");
      expect(demoted.status, `demote ${round}`).toBe(200);
    }
  }, 60_000);
});
