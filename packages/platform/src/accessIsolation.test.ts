import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as idempotency from "./idempotency";
import * as invites from "./invites";
import * as links from "./links";
import * as members from "./members";
import * as resetLinks from "./resetLinks";
import { TEST_COST as cost, insertPerson, insertWorkspace } from "./testing";
import * as tokens from "./tokens";
import * as users from "./users";
import * as access from "./workspaceAccess";
import * as workspaces from "./workspaces";

/**
 * Two workspaces with people of their own. The owner of A, who has no role on the server, calls every
 * service with ids of B and with ids that are nowhere: both have to read the same and change nothing.
 */
const T0 = new Date("2026-01-02T03:04:05.000Z");
const MODULES = { access, idempotency, invites, links, members, resetLinks, tokens, users, workspaces };

type Refs = { workspaceId: string; userId: string; tokenId: string; linkId: string; resetId: string };
type Call = (db: Db, refs: Refs, me: { actorId: string; now: Date }) => Promise<unknown>;

/** Given a workspace and people or things in it. */
const SCOPED: Record<string, Call> = {
  "access.lockAccess": async (db, r, me) =>
    (await access.lockAccess(db, { workspaceId: r.workspaceId, actorId: me.actorId, targetId: r.userId }))
      .target,
  "invites.createInvite": (db, r, me) =>
    invites.createInvite(db, { workspaceId: r.workspaceId, role: "member" }, T0, me),
  "invites.listOpenInvites": (db, r, me) => invites.listOpenInvites(db, r, T0, me),
  "invites.revokeInvite": (db, r, me) =>
    invites.revokeInvite(db, { workspaceId: r.workspaceId, id: r.linkId }, T0, me),
  "members.changeMemberRole": (db, r, me) => members.changeMemberRole(db, { ...r, role: "admin" }, me),
  "members.leaveWorkspace": (db, r, me) => members.leaveWorkspace(db, r.workspaceId, me),
  "members.removeWorkspaceMember": (db, r, me) => members.removeWorkspaceMember(db, r, me),
  "resetLinks.createResetLink": (db, r, me) => resetLinks.createResetLink(db, r.userId, T0, me),
  "resetLinks.revokeResetLink": (db, r, me) => resetLinks.revokeResetLink(db, r.resetId, T0, me),
  "tokens.createApiToken": (db, r, me) =>
    tokens.createApiToken(db, { userId: me.actorId, workspaceId: r.workspaceId }, "new", T0),
  "tokens.listAllApiTokens": (db, r, me) =>
    tokens.listAllApiTokens(db, { ...me, workspaceId: r.workspaceId }, { includeRevoked: true }),
  "tokens.listApiTokens": (db, r, me) =>
    tokens.listApiTokens(db, { userId: me.actorId, workspaceId: r.workspaceId }, { includeRevoked: true }),
  "tokens.revokeAnyApiToken": (db, r, me) =>
    tokens.revokeAnyApiToken(db, { ...me, workspaceId: r.workspaceId, id: r.tokenId }, T0),
  "users.adminSetUserPassword": (db, r, me) =>
    users.adminSetUserPassword(db, r.userId, "new password", { ...me, cost }),
  "users.createUser": (db, r, me) =>
    users.createUser(
      db,
      {
        username: "typed",
        email: "typed@example.com",
        password: "new password",
        workspace: { id: r.workspaceId, role: "member" },
      },
      { ...me, cost },
    ),
  "users.updateUserAdmin": (db, r, me) => users.updateUserAdmin(db, r.userId, { username: "renamed" }, me),
  "workspaces.changeWorkspaceAddress": (db, r, me) =>
    workspaces.changeWorkspaceAddress(db, r.workspaceId, "new-address", me),
  "workspaces.createWorkspace": (db, r, me) =>
    workspaces.createWorkspace(db, { name: "New", slug: r.workspaceId, ownerId: r.userId }, me),
  "workspaces.listOwnerCandidates": (db, r, me) => workspaces.listOwnerCandidates(db, r.workspaceId, me),
  "workspaces.renameWorkspace": (db, r, me) => workspaces.renameWorkspace(db, r.workspaceId, "New", me),
  "workspaces.setWorkspaceArchived": (db, r, me) =>
    workspaces.setWorkspaceArchived(db, r.workspaceId, true, me),
  "workspaces.transferWorkspace": (db, r, me) =>
    workspaces.transferWorkspace(db, r.workspaceId, r.userId, me),
};

/** Asked only about the workspace a request is for, so there it must not find people from elsewhere. */
const READS: Record<string, Call> = {
  "workspaces.getWorkspaceOf": (db, r) => workspaces.getWorkspaceOf(db, r.userId, r.workspaceId),
  "access.rolesIn": async (db, r) => [...(await access.rolesIn(db, r.workspaceId, [r.userId])).keys()].length,
  "members.getWorkspaceMember": (db, r) => members.getWorkspaceMember(db, r.workspaceId, r.userId),
};

/** Only for the server's owner and admins, or about the caller's own account. */
const SERVER_ONLY: Record<string, Call> = {
  "resetLinks.listOpenResetLinks": (db, _r, me) => resetLinks.listOpenResetLinks(db, me.actorId, T0),
  "users.listAccounts": (db, _r, me) => users.listAccounts(db, me.actorId),
  "workspaces.listServerWorkspaces": (db, _r, me) => workspaces.listServerWorkspaces(db, me.actorId),
};

/** No services: checks of a value, parts that services put together, sign-in, setup, and the token of a link. */
const NOT_ASKED = new Set([
  "access.activeRoleIn",
  "access.assertServerManager",
  "access.lockWorkspace",
  "access.ownerIdOf",
  "access.personNotFound",
  "access.workspaceArchived",
  "access.workspaceNotFound",
  "idempotency.idempotencyConflict",
  "idempotency.idempotencyGone",
  "idempotency.onceOnServer",
  "idempotency.purgeServerIdempotencyKeys",
  "idempotency.requestHashOf",
  "invites.revokeInvitesBeyond",
  "invites.revokeInvitesOf",
  "links.acceptLink",
  "links.inspectLink",
  "links.joinWithInvite",
  "links.purgeOldLinks",
  "links.resolveLink",
  "members.listWorkspaceMembers",
  "members.memberIdsOf",
  "members.workspaceIdsOf",
  "resetLinks.revokeResetLinksOf",
  "tokens.isApiTokenActive",
  "tokens.verifyApiToken",
  "users.actorOf",
  "users.assertCanManage",
  "users.assertCanManageMember",
  "users.bootstrapUser",
  "users.bootstrapUserWithSession",
  "users.getAccount",
  "users.getUser",
  "users.hashPassword",
  "users.hasUser",
  "users.isNameTaken",
  "users.listUsers",
  "users.lockUsers",
  "users.loginThrottleKey",
  "users.mapUserUniqueError",
  "users.resolveScryptCost",
  "users.setUserCredentials",
  "users.touchUserActivity",
  "users.userFromRow",
  "users.validateEmail",
  "users.validateRole",
  "users.validateUsername",
  "users.verifyLoginWithHash",
  "users.verifyPasswordById",
  "workspaces.addWorkspaceMember",
  "workspaces.createFirstWorkspace",
  "workspaces.listWorkspacesOf",
  "workspaces.validateWorkspaceName",
]);

let db: Db;
let me: { actorId: string; now: Date };
let theirs: Refs;
let mine: Refs;
const nowhere: Refs = {
  workspaceId: "ws-x",
  userId: "nobody",
  tokenId: "no-token",
  linkId: "no-link",
  resetId: "no-reset",
};

async function fill(slug: string, root: string): Promise<{ refs: Refs; ownerId: string }> {
  const workspaceId = await insertWorkspace(db, slug);
  const owner = await insertPerson(db, `${slug}-owner`, { in: { [workspaceId]: "owner" } });
  const user = await insertPerson(db, `${slug}-secret`, { in: { [workspaceId]: "member" } });
  const as = { actorId: owner.id };
  const key = await tokens.createApiToken(db, { userId: user.id, workspaceId }, `${slug}-secret`, T0);
  const link = await invites.createInvite(db, { workspaceId, role: "member" }, T0, as);
  const reset = await resetLinks.createResetLink(db, user.id, T0, { actorId: root });
  const refs = {
    workspaceId,
    userId: user.id,
    tokenId: key.record.id,
    linkId: link.record.id,
    resetId: reset.record.id,
  };
  return { refs, ownerId: owner.id };
}

const contents = async (of: Db) =>
  JSON.stringify([
    await of.select().from(schema.users).orderBy(schema.users.id),
    await of.select().from(schema.workspaces).orderBy(schema.workspaces.id),
    await of.select().from(schema.workspaceMembers).orderBy(schema.workspaceMembers.userId),
    await of.select().from(schema.workspaceInvites).orderBy(schema.workspaceInvites.id),
    await of.select().from(schema.passwordResetLinks).orderBy(schema.passwordResetLinks.id),
    await of.select().from(schema.apiTokens).orderBy(schema.apiTokens.id),
  ]);

/** The answer or the error, with whether anything changed; what it does is taken back. */
async function answer(call: Call, refs: Refs) {
  const undo = new Error("undo");
  let result: { said: string; changed: boolean } | undefined;
  await db
    .transaction(async (tx) => {
      const txDb = tx as unknown as Db;
      const before = await contents(txDb);
      const said = await tx
        .transaction((inner) => call(inner as unknown as Db, refs, me))
        .then(
          (value) => JSON.stringify({ value }),
          (err: { code?: string; message: string }) =>
            JSON.stringify({ code: err.code, message: err.message }),
        );
      result = { said, changed: (await contents(txDb)) !== before };
      throw undo;
    })
    .catch((err) => {
      if (err !== undo) throw err;
    });
  if (!result) throw new Error("no answer");
  return result;
}

beforeAll(async () => {
  ({ db } = await useTestDb());
  const root = await insertPerson(db, "root", { serverRole: "owner" });
  const a = await fill("a", root.id);
  mine = a.refs;
  me = { actorId: a.ownerId, now: T0 };
  theirs = (await fill("b", root.id)).refs;
});

describe("people of another workspace", () => {
  it("has a case for every exported function", () => {
    const functions = Object.entries(MODULES).flatMap(([module, exports]) =>
      Object.entries(exports)
        .filter(([, value]) => typeof value === "function" && !/^class /.test(String(value)))
        .map(([name]) => `${module}.${name}`),
    );
    expect(
      [...Object.keys(SCOPED), ...Object.keys(READS), ...Object.keys(SERVER_ONLY), ...NOT_ASKED].sort(),
    ).toEqual(functions.sort());
  });

  it.each([...Object.keys(SCOPED), ...Object.keys(READS)])("do not exist for %s", async (name) => {
    const call = (SCOPED[name] ?? READS[name]) as Call;
    const missing = await answer(call, nowhere);
    // Everything of theirs, and each of their things as if it were in the caller's own workspace.
    const inMine = { ...theirs, workspaceId: mine.workspaceId };
    for (const refs of name in READS ? [inMine] : [theirs, inMine]) {
      const foreign = await answer(call, refs);
      const same =
        refs.workspaceId === mine.workspaceId
          ? await answer(call, { ...nowhere, workspaceId: mine.workspaceId })
          : missing;
      const comparable = (said: string) => said.replace(/"(token|id|tokenHash|prefix)":"[^"]*"/g, '"$1":"…"');
      expect(comparable(foreign.said)).toBe(comparable(same.said));
      expect(foreign.changed).toBe(same.changed);
      expect(foreign.said).not.toContain("b-secret");
    }
    expect(missing.changed).toBe(false);
  });

  it("stay out of what only the server's owner and admins may ask", async () => {
    for (const [name, call] of Object.entries(SERVER_ONLY)) {
      expect((await answer(call, theirs)).said, name).toContain('"code":"forbidden"');
    }
  });

  it("are not even locked, so how long an answer takes says nothing", async () => {
    await db.transaction(async (tx) => {
      await tx.select().from(schema.users).where(eq(schema.users.id, theirs.userId)).for("update");
      const target = { workspaceId: mine.workspaceId, userId: theirs.userId };
      for (const call of [
        () => members.removeWorkspaceMember(db, target, me),
        () => members.changeMemberRole(db, { ...target, role: "admin" }, me),
        () => workspaces.transferWorkspace(db, mine.workspaceId, theirs.userId, me),
      ]) {
        await expect(call()).rejects.toMatchObject({ message: "That person is not in this workspace" });
      }
    });
  });
});
