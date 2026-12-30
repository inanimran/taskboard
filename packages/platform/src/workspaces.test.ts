import type { Db } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createInvite, listOpenInvites } from "./invites";
import { acceptLink, inspectLink, joinWithInvite, resolveLink } from "./links";
import { changeMemberRole, leaveWorkspace, listWorkspaceMembers, removeWorkspaceMember } from "./members";
import { TEST_COST as cost, insertPerson, insertWorkspace, memberRoles } from "./testing";
import { createApiToken, listAllApiTokens, listApiTokens, verifyApiToken } from "./tokens";
import { bootstrapUser, bootstrapUserWithSession, createUser, listAccounts, updateUserAdmin } from "./users";
import { activeRoleIn } from "./workspaceAccess";
import {
  changeWorkspaceAddress,
  createWorkspace,
  listOwnerCandidates,
  listServerWorkspaces,
  listWorkspacesOf,
  renameWorkspace,
  setWorkspaceArchived,
  transferWorkspace,
} from "./workspaces";

const T0 = new Date("2026-01-02T03:04:05.000Z");
const notFound = { code: "not_found", message: "Workspace not found" };
const forbidden = { code: "forbidden" };

/** Workspace A with an owner, an admin and a member, and a server owner and admin who are not in it. */
async function setup() {
  const { db } = await useTestDb();
  const a = await insertWorkspace(db, "a");
  const people = {
    serverOwner: await insertPerson(db, "server-owner", { serverRole: "owner" }),
    serverAdmin: await insertPerson(db, "server-admin", { serverRole: "admin" }),
    owner: await insertPerson(db, "owner1", { in: { [a]: "owner" } }),
    admin: await insertPerson(db, "admin", { in: { [a]: "admin" } }),
    member: await insertPerson(db, "member", { in: { [a]: "member" } }),
    outsider: await insertPerson(db, "outsider"),
  };
  return { db, a, ...people };
}

const as = (user: { id: string }) => ({ actorId: user.id, now: T0 });
const turnOff = (db: Db, id: string) =>
  db.update(schema.users).set({ disabledAt: T0.toISOString() }).where(eq(schema.users.id, id));

describe("the first workspace", () => {
  const account = { username: "root", email: "root@example.com", password: "root password" };
  const ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

  it("comes with the first account, which owns it, under a free address", async () => {
    for (const [workspaceName, name, slug] of [
      [undefined, "Workspace", "main"],
      [" Müller & Co ", "Müller & Co", "muller-co"],
      ["Settings", "Settings", "settings-1"],
      // An address that looks like an id could be taken for one.
      [ID, ID, `${ID}-1`],
    ]) {
      const { db } = await useTestDb();
      const user = await bootstrapUser(
        db,
        { ...account, ...(workspaceName ? { workspaceName } : {}) },
        { cost },
      );
      expect(user?.role).toBe("owner");
      const [workspace] = await listWorkspacesOf(db, user?.id ?? "");
      expect(workspace).toMatchObject({ name, slug, role: "owner", archivedAt: null });
    }
  });

  it("is made once when two setups run at the same time, and not at all with a bad name", async () => {
    const { db } = await useTestDb();
    await expect(bootstrapUser(db, { ...account, workspaceName: " " }, { cost })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(await db.select().from(schema.users)).toEqual([]);
    const results = await Promise.all(
      ["one", "two"].map((username) =>
        bootstrapUserWithSession(db, { ...account, username, email: `${username}@example.com` }, T0, {
          cost,
        }),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(schema.workspaces)).toHaveLength(1);
    expect(await db.select().from(schema.workspaceMembers)).toHaveLength(1);
  });
});

describe("creating a workspace", () => {
  it("is for the server's owner and admins, who own it", async () => {
    const { db, serverOwner, serverAdmin, owner, outsider } = await setup();
    for (const [index, actor] of [serverOwner, serverAdmin].entries()) {
      const made = await createWorkspace(db, { name: "New", slug: `New-${index}` }, as(actor));
      expect(made).toMatchObject({ name: "New", slug: `new-${index}` });
      expect(await memberRoles(db, made.id)).toEqual({ [actor.username]: "owner" });
    }
    for (const actor of [owner, outsider]) {
      await expect(createWorkspace(db, { name: "", slug: "a" }, as(actor))).rejects.toMatchObject(forbidden);
    }
  });

  it("can name an existing account as the owner, and then its maker is not in it", async () => {
    const { db, serverAdmin, outsider } = await setup();
    const input = { name: "Theirs", slug: "theirs", ownerId: outsider.id };
    const made = await createWorkspace(db, input, as(serverAdmin));
    expect(await memberRoles(db, made.id)).toEqual({ outsider: "owner" });
    expect(await activeRoleIn(db, made.id, serverAdmin.id)).toBeNull();
    await expect(renameWorkspace(db, made.id, "Mine", as(serverAdmin))).rejects.toMatchObject(notFound);

    await turnOff(db, outsider.id);
    await expect(createWorkspace(db, { ...input, slug: "again" }, as(serverAdmin))).rejects.toMatchObject({
      code: "conflict",
      message: "That account is disabled",
    });
    await expect(
      createWorkspace(db, { ...input, slug: "again", ownerId: "nobody" }, as(serverAdmin)),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses an address that is taken or reserved, also when two ask at once", async () => {
    const { db, serverOwner, serverAdmin } = await setup();
    const make = (slug: string, actor = serverOwner) => createWorkspace(db, { name: "New", slug }, as(actor));
    await expect(make("A")).rejects.toMatchObject({
      code: "conflict",
      message: "That address is already taken",
    });
    await expect(make("workspace")).rejects.toMatchObject({ code: "invalid" });
    const results = await Promise.allSettled([make("both"), make("both", serverAdmin)]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.select().from(schema.workspaces)).toHaveLength(2);
    expect(await db.select().from(schema.workspaceMembers)).toHaveLength(4);
  });

  it("shows the server's owner and admins which workspaces there are, and nobody else", async () => {
    const { db, a, serverOwner, serverAdmin, owner } = await setup();
    for (const actor of [serverOwner, serverAdmin]) {
      expect(await listServerWorkspaces(db, actor.id)).toEqual([
        {
          id: a,
          slug: "a",
          name: "a",
          archivedAt: null,
          createdAt: expect.any(String),
          owner: { id: owner.id, username: "owner1", disabled: false },
        },
      ]);
      expect(await listWorkspacesOf(db, actor.id)).toEqual([]);
      expect(await listAccounts(db, actor.id)).toHaveLength(6);
    }
    await expect(listServerWorkspaces(db, owner.id)).rejects.toMatchObject(forbidden);
  });
});

describe("a workspace's address", () => {
  it("is changed by the server's owner and admins only, to one that is free", async () => {
    const { db, a, serverAdmin, owner, outsider } = await setup();
    await insertWorkspace(db, "b");
    const change = (slug: string, actor = serverAdmin, id = a) =>
      changeWorkspaceAddress(db, id, slug, as(actor));
    for (const actor of [owner, outsider]) {
      // The same for a free address and a taken one: nobody else learns which exist.
      const answers = await Promise.all(
        ["b", "free"].map((slug) => change(slug, actor).catch((err) => `${err}`)),
      );
      expect(answers[0]).toBe(answers[1]);
      await expect(change("free", actor)).rejects.toMatchObject(forbidden);
    }
    await expect(change("b")).rejects.toMatchObject({ code: "conflict" });
    await expect(change("settings")).rejects.toMatchObject({ code: "invalid" });
    const id = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    const likeAnId = { message: "The address can't look like an id" };
    await expect(change(id)).rejects.toMatchObject(likeAnId);
    await expect(createWorkspace(db, { name: "Id", slug: id }, as(serverAdmin))).rejects.toMatchObject(
      likeAnId,
    );
    await expect(change("free", serverAdmin, "nowhere")).rejects.toMatchObject(notFound);
    expect(await change("Fresh")).toMatchObject({ id: a, slug: "fresh", name: "a" });
    expect(await change("fresh")).toMatchObject({ slug: "fresh" });
  });

  it("keeps an address it once had for itself", async () => {
    const { db, a, serverAdmin, owner } = await setup();
    const b = await createWorkspace(db, { name: "B", slug: "b", ownerId: owner.id }, as(serverAdmin));
    const change = (id: string, slug: string) => changeWorkspaceAddress(db, id, slug, as(serverAdmin));
    await change(b.id, "b2");
    await change(b.id, "b3");

    // Like one that is in use, without a word about whose it is or was.
    const taken = { code: "conflict", message: "That address is already taken", details: undefined };
    for (const slug of ["b", "b2", "b3", "B"]) {
      await expect(change(a, slug)).rejects.toMatchObject(taken);
      await expect(createWorkspace(db, { name: "New", slug }, as(serverAdmin))).rejects.toMatchObject(taken);
    }
    const mine = async () =>
      (await listWorkspacesOf(db, owner.id)).map(({ slug, formerSlugs }) => [slug, ...formerSlugs]);
    expect(await mine()).toEqual([["b3", "b", "b2"], ["a"]]);
    expect(await change(b.id, "b")).toMatchObject({ slug: "b" });
    expect(await mine()).toEqual([["b", "b2", "b3"], ["a"]]);
    // Whoever manages the server sees where it is now, and no more.
    for (const listed of await listServerWorkspaces(db, serverAdmin.id)) {
      expect(listed).not.toHaveProperty("formerSlugs");
    }
  });

  it("gives an address that is just being given up to nobody else", async () => {
    const { db, a, serverAdmin, owner } = await setup();
    const { id: b } = await createWorkspace(db, { name: "B", slug: "b", ownerId: owner.id }, as(serverAdmin));
    for (let round = 0; round < 10; round++) {
      const outcomes = await Promise.allSettled([
        changeWorkspaceAddress(db, b, round % 2 ? "b" : "moved", as(serverAdmin)),
        changeWorkspaceAddress(db, a, round % 2 ? "moved" : "b", as(serverAdmin)),
        createWorkspace(db, { name: "C", slug: round % 2 ? "moved" : "b" }, as(serverAdmin)),
      ]);
      expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    }
  });
});

describe("an account without a workspace", () => {
  it("can be typed in and then named as the owner of a new one", async () => {
    const { db, serverAdmin, owner } = await setup();
    const input = { username: "boss", email: "boss@example.com", password: "boss password" };
    await expect(createUser(db, input, { ...as(owner), cost })).rejects.toMatchObject(forbidden);
    const boss = await createUser(db, input, { ...as(serverAdmin), cost });
    expect(boss.role).toBe("member");
    expect(await listWorkspacesOf(db, boss.id)).toEqual([]);
    const made = await createWorkspace(db, { name: "New", slug: "fresh", ownerId: boss.id }, as(serverAdmin));
    expect(await listWorkspacesOf(db, boss.id)).toMatchObject([{ id: made.id, role: "owner" }]);
  });
});

describe("a workspace's name", () => {
  it("is changed by its owner and admins", async () => {
    const { db, a, owner, admin, member, serverOwner } = await setup();
    expect(await renameWorkspace(db, a, " Two ", as(owner))).toMatchObject({ name: "Two", slug: "a" });
    expect(await renameWorkspace(db, a, "Three", as(admin))).toMatchObject({ name: "Three" });
    await expect(renameWorkspace(db, a, "Four", as(member))).rejects.toMatchObject(forbidden);
    await expect(renameWorkspace(db, a, "Four", as(serverOwner))).rejects.toMatchObject(notFound);
    await expect(renameWorkspace(db, a, "x".repeat(101), as(owner))).rejects.toMatchObject({
      code: "invalid",
    });
    expect(await listWorkspacesOf(db, owner.id)).toMatchObject([{ name: "Three" }]);
  });
});

describe("archiving", () => {
  it("is for the owner alone, stops everybody's work and keys, and can be taken back", async () => {
    const { db, a, owner, admin, member, serverOwner, outsider } = await setup();
    for (const actor of [admin, member]) {
      await expect(setWorkspaceArchived(db, a, true, as(actor))).rejects.toMatchObject(forbidden);
    }
    for (const actor of [serverOwner, outsider]) {
      await expect(setWorkspaceArchived(db, a, true, as(actor))).rejects.toMatchObject(notFound);
    }
    const key = await createApiToken(db, { userId: member.id, workspaceId: a }, "agent", T0);
    const link = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(owner));
    const rows = async () => [
      await db.select().from(schema.workspaceMembers),
      await db.select().from(schema.workspaceInvites),
      await db.select().from(schema.apiTokens),
    ];
    const before = await rows();

    expect((await setWorkspaceArchived(db, a, true, as(owner))).archivedAt).toBe(T0.toISOString());
    const later = { ...as(owner), now: new Date(T0.getTime() + 1000) };
    expect((await setWorkspaceArchived(db, a, true, later)).archivedAt).toBe(T0.toISOString());
    expect(await rows()).toEqual(before);
    expect(await activeRoleIn(db, a, owner.id)).toBeNull();
    expect(await verifyApiToken(db, key.token, T0)).toBeNull();
    // The link says why it does not work for now, and nobody can use it.
    expect(await inspectLink(db, link.token, T0)).toMatchObject({ workspaceName: "a", archived: true });
    await expect(joinWithInvite(db, link.token, outsider.id, T0)).rejects.toMatchObject({
      name: "InvalidLinkError",
    });
    await expect(
      acceptLink(
        db,
        link.token,
        { username: "new", email: "new@example.com", password: "new password" },
        T0,
        {
          cost,
        },
      ),
    ).rejects.toMatchObject({ name: "InvalidLinkError" });
    const archived = { code: "workspace_archived", message: "This workspace is archived" };
    for (const call of [
      () => renameWorkspace(db, a, "New", as(owner)),
      () => createInvite(db, { workspaceId: a, role: "member" }, T0, as(owner)),
      () => listOpenInvites(db, { workspaceId: a }, T0, as(owner)),
      () => changeMemberRole(db, { workspaceId: a, userId: member.id, role: "admin" }, as(owner)),
      () => removeWorkspaceMember(db, { workspaceId: a, userId: member.id }, as(owner)),
      () => transferWorkspace(db, a, admin.id, as(owner)),
      () => createApiToken(db, { userId: member.id, workspaceId: a }, "second", T0),
      () => listAllApiTokens(db, { actorId: owner.id, workspaceId: a }),
    ]) {
      await expect(call()).rejects.toMatchObject(archived);
    }
    expect((await listWorkspacesOf(db, member.id))[0]?.archivedAt).toBe(T0.toISOString());

    expect((await setWorkspaceArchived(db, a, false, as(owner))).archivedAt).toBeNull();
    expect(await rows()).toEqual(before);
    expect(await verifyApiToken(db, key.token, T0)).toMatchObject({ userId: member.id });
    expect(await inspectLink(db, link.token, T0)).toMatchObject({ archived: false });
  });
});

describe("a new owner", () => {
  it("is a member the owner hands the workspace to; the old one becomes an admin", async () => {
    const { db, a, owner, admin, member, serverOwner, outsider } = await setup();
    const adminLink = await createInvite(db, { workspaceId: a, role: "admin" }, T0, as(owner));
    const memberLink = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(owner));
    for (const actor of [admin, member]) {
      await expect(transferWorkspace(db, a, actor.id, as(actor))).rejects.toMatchObject(forbidden);
    }
    for (const actor of [serverOwner, outsider]) {
      await expect(transferWorkspace(db, a, member.id, as(actor))).rejects.toMatchObject(notFound);
    }
    await expect(transferWorkspace(db, a, owner.id, as(owner))).rejects.toMatchObject({ code: "conflict" });
    const errors = await Promise.all(
      [outsider.id, "nobody"].map((id) => transferWorkspace(db, a, id, as(owner)).catch((err) => `${err}`)),
    );
    expect(errors[0]).toBe(errors[1]);

    expect(await transferWorkspace(db, a, member.id, as(owner))).toEqual({
      ownerId: member.id,
      previousOwnerId: owner.id,
    });
    expect(await memberRoles(db, a)).toEqual({ owner1: "admin", admin: "admin", member: "owner" });
    await expect(inspectLink(db, adminLink.token, T0)).rejects.toMatchObject({ code: "invalid" });
    expect(await inspectLink(db, memberLink.token, T0)).toMatchObject({ role: "member" });
    await expect(transferWorkspace(db, a, owner.id, as(owner))).rejects.toMatchObject(forbidden);

    // A link that stopped does not work again when its maker gets the workspace back.
    await transferWorkspace(db, a, owner.id, as(member));
    await expect(inspectLink(db, adminLink.token, T0)).rejects.toMatchObject({ code: "invalid" });
  });

  it("is named by the server's owner or an admin while the present one is turned off", async () => {
    const { db, a, owner, admin, member, serverOwner, serverAdmin, outsider } = await setup();
    await expect(listOwnerCandidates(db, a, as(serverOwner))).rejects.toMatchObject(notFound);
    await turnOff(db, owner.id);
    for (const actor of [admin, member]) {
      await expect(transferWorkspace(db, a, admin.id, as(actor))).rejects.toMatchObject(forbidden);
      await expect(listOwnerCandidates(db, a, as(actor))).rejects.toMatchObject(forbidden);
    }
    await expect(transferWorkspace(db, a, serverAdmin.id, as(serverAdmin))).rejects.toMatchObject({
      message: "That person is not in this workspace",
    });
    await expect(transferWorkspace(db, a, outsider.id, as(outsider))).rejects.toMatchObject(notFound);
    expect(await listOwnerCandidates(db, a, as(serverAdmin))).toEqual([
      { id: admin.id, username: "admin", member: true },
      { id: member.id, username: "member", member: true },
    ]);
    // Also when it is archived, or nobody could ever bring it back.
    await db.update(schema.workspaces).set({ archivedAt: T0.toISOString() });
    await transferWorkspace(db, a, member.id, as(serverAdmin));
    expect(await memberRoles(db, a)).toEqual({ owner1: "admin", admin: "admin", member: "owner" });
    await setWorkspaceArchived(db, a, false, as(member));

    await turnOff(db, admin.id);
    await turnOff(db, member.id);
    await expect(transferWorkspace(db, a, admin.id, as(serverOwner))).rejects.toMatchObject({
      message: "That account is disabled",
    });
  });

  it("can come from outside only when no other enabled member is left, and only from the server's owner", async () => {
    const { db, a, owner, admin, member, serverOwner, serverAdmin, outsider } = await setup();
    await turnOff(db, owner.id);
    await turnOff(db, admin.id);
    const outside = "That person is not in this workspace";
    for (const actor of [serverOwner, serverAdmin]) {
      await expect(transferWorkspace(db, a, outsider.id, as(actor))).rejects.toThrow(outside);
      expect(await listOwnerCandidates(db, a, as(actor))).toEqual([
        { id: member.id, username: "member", member: true },
      ]);
    }
    await turnOff(db, member.id);

    // An admin could have turned the last one off just to get in.
    expect(await listOwnerCandidates(db, a, as(serverAdmin))).toEqual([]);
    for (const target of [serverAdmin, outsider, serverOwner]) {
      await expect(transferWorkspace(db, a, target.id, as(serverAdmin))).rejects.toMatchObject(forbidden);
    }
    expect(await memberRoles(db, a)).toEqual({ owner1: "owner", admin: "admin", member: "member" });

    const candidates = await listOwnerCandidates(db, a, as(serverOwner));
    expect(candidates).toContainEqual({ id: outsider.id, username: "outsider", member: false });
    expect(candidates.some(({ id }) => id === owner.id || id === member.id)).toBe(false);
    await expect(transferWorkspace(db, a, outsider.id, as(outsider))).rejects.toMatchObject(notFound);
    await expect(transferWorkspace(db, a, "nobody", as(serverOwner))).rejects.toThrow(outside);

    await transferWorkspace(db, a, outsider.id, as(serverOwner));
    expect(await memberRoles(db, a)).toEqual({
      owner1: "admin",
      admin: "admin",
      member: "member",
      outsider: "owner",
    });
    expect((await listWorkspacesOf(db, outsider.id)).map(({ id, role }) => [id, role])).toContainEqual([
      a,
      "owner",
    ]);
  });
});

describe("an admin of the server", () => {
  it("can take over a workspace only as somebody who is in it already", async () => {
    const { db, a, owner, admin, member, serverAdmin } = await setup();
    const join = { workspaceId: a, userId: serverAdmin.id, role: "member" as const };
    await db.insert(schema.workspaceMembers).values(join);
    for (const { id } of [owner, admin, member]) {
      await updateUserAdmin(db, id, { disabled: true }, as(serverAdmin));
    }
    expect((await listOwnerCandidates(db, a, as(serverAdmin))).map(({ id }) => id)).toEqual([serverAdmin.id]);
    await transferWorkspace(db, a, serverAdmin.id, as(serverAdmin));
    expect((await memberRoles(db, a))["server-admin"]).toBe("owner");
  });

  it("gets into a workspace by no other way after turning everybody in it off", async () => {
    const { db, a, owner, admin, member, serverAdmin, outsider } = await setup();
    const link = await createInvite(db, { workspaceId: a, role: "admin" }, T0, as(owner));
    for (const { id } of [owner, admin, member]) {
      await updateUserAdmin(db, id, { disabled: true }, as(serverAdmin));
    }
    const typed = {
      username: "friend",
      email: "friend@example.com",
      password: "some password",
      workspace: { id: a, role: "member" },
    };
    for (const attempt of [
      () => createInvite(db, { workspaceId: a, role: "member" }, T0, as(serverAdmin)),
      () => createUser(db, typed, { ...as(serverAdmin), cost }),
      () => changeMemberRole(db, { workspaceId: a, userId: member.id, role: "admin" }, as(serverAdmin)),
      () => joinWithInvite(db, link.token, outsider.id, T0),
      () => createApiToken(db, { userId: serverAdmin.id, workspaceId: a }, "key", T0),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ code: expect.stringMatching(/not_found|invalid/) });
    }
    const friend = { ...typed, workspace: undefined, serverRole: "admin" };
    await expect(createUser(db, friend, { ...as(serverAdmin), cost })).rejects.toMatchObject(forbidden);
    expect(Object.keys(await memberRoles(db, a)).sort()).toEqual(["admin", "member", "owner1"]);
  });
});

describe("the two kinds of role", () => {
  it("never follow each other", async () => {
    const { db, a, owner, member, serverOwner } = await setup();
    await updateUserAdmin(db, member.id, { role: "admin" }, as(serverOwner));
    expect((await memberRoles(db, a)).member).toBe("member");
    await updateUserAdmin(db, member.id, { role: "member" }, as(serverOwner));
    await changeMemberRole(db, { workspaceId: a, userId: member.id, role: "admin" }, as(owner));
    const [row] = await db.select().from(schema.users).where(eq(schema.users.id, member.id));
    expect(row?.role).toBe("member");
  });

  it("both count for typing in somebody's details", async () => {
    const { db, a, owner, serverOwner, serverAdmin } = await setup();
    const type = (actor: { id: string }, username: string, role = "member", workspaceId = a) =>
      createUser(
        db,
        {
          username,
          email: `${username}@example.com`,
          password: "some password",
          workspace: { id: workspaceId, role },
        },
        { ...as(actor), cost },
      );
    // No right on the server; no right in the workspace; no such workspace, which reads the same.
    await expect(type(owner, "one")).rejects.toMatchObject(forbidden);
    await expect(type(serverOwner, "one")).rejects.toMatchObject(notFound);
    await expect(type(serverOwner, "one", "member", "nowhere")).rejects.toMatchObject(notFound);
    await db
      .insert(schema.workspaceMembers)
      .values({ workspaceId: a, userId: serverAdmin.id, role: "member" });
    await expect(type(serverAdmin, "one")).rejects.toMatchObject(forbidden);
    await changeMemberRole(db, { workspaceId: a, userId: serverAdmin.id, role: "admin" }, as(owner));
    await expect(type(serverAdmin, "one", "admin")).rejects.toMatchObject(forbidden);
    expect(await type(serverAdmin, "one")).toMatchObject({ role: "member" });
    await transferWorkspace(db, a, serverAdmin.id, as(owner));
    expect(await type(serverAdmin, "two", "admin")).toMatchObject({ role: "member" });
    expect(await memberRoles(db, a)).toMatchObject({ one: "member", two: "admin" });
  });

  it("only the server's owner makes an account an admin there", async () => {
    const { db, serverOwner, serverAdmin } = await setup();
    const account = { username: "new", email: "new@example.com", password: "some password" };
    for (const [actor, serverRole] of [
      [serverAdmin, "admin"],
      [serverOwner, "owner"],
    ] as const) {
      await expect(createUser(db, { ...account, serverRole }, { ...as(actor), cost })).rejects.toMatchObject(
        forbidden,
      );
    }
    expect(
      await createUser(db, { ...account, serverRole: "admin" }, { ...as(serverOwner), cost }),
    ).toMatchObject({ role: "admin" });
  });
});

describe("a link into a workspace", () => {
  const person = { username: "new", email: "new@example.com", password: "new password" };

  it("gives a new person an account and the role there, and none on the server", async () => {
    const { db, a, owner } = await setup();
    const { token } = await createInvite(db, { workspaceId: a, role: "admin" }, T0, as(owner));
    expect(await inspectLink(db, token, T0)).toEqual({
      kind: "invite",
      workspaceId: a,
      workspaceName: "a",
      archived: false,
      role: "admin",
    });
    const { user, workspaceId } = await acceptLink(db, token, person, T0, { cost });
    expect([user.role, workspaceId]).toEqual(["member", a]);
    expect((await memberRoles(db, a)).new).toBe("admin");
    expect(await db.select().from(schema.workspaceInvites)).toMatchObject([
      { usedAt: T0.toISOString(), usedByUserId: user.id },
    ]);
  });

  it("adds somebody who has an account, once", async () => {
    const { db, a, owner, member, outsider } = await setup();
    const { token } = await createInvite(db, { workspaceId: a, role: "admin" }, T0, as(owner));
    // Somebody who is already in it does not use it up, and does not get its role either.
    await expect(joinWithInvite(db, token, member.id, T0)).rejects.toMatchObject({
      code: "conflict",
      message: "You are already in this workspace",
    });
    expect((await memberRoles(db, a)).member).toBe("member");
    expect(await joinWithInvite(db, token, outsider.id, T0)).toEqual({ workspaceId: a, role: "admin" });
    expect((await memberRoles(db, a)).outsider).toBe("admin");
    await expect(joinWithInvite(db, token, outsider.id, T0)).rejects.toMatchObject({ code: "invalid" });
    expect(await db.select().from(schema.users)).toHaveLength(6);
  });

  it("is refused to an account that is turned off, and dies with its maker's right", async () => {
    const { db, a, owner, admin, serverOwner, outsider } = await setup();
    const make = () => createInvite(db, { workspaceId: a, role: "member" }, T0, as(admin));
    const dead = async (token: string) => {
      await expect(inspectLink(db, token, T0)).rejects.toMatchObject({ name: "InvalidLinkError" });
      await expect(joinWithInvite(db, token, outsider.id, T0)).rejects.toMatchObject({
        name: "InvalidLinkError",
      });
    };
    const first = await make();
    const off = await insertPerson(db, "off", { disabled: true });
    await expect(joinWithInvite(db, first.token, off.id, T0)).rejects.toMatchObject(forbidden);

    const role = (next: string) =>
      changeMemberRole(db, { workspaceId: a, userId: admin.id, role: next }, as(owner));
    await role("member");
    await dead(first.token);
    await role("admin");
    await dead(first.token);

    const second = await make();
    await updateUserAdmin(db, admin.id, { disabled: true }, as(serverOwner));
    await updateUserAdmin(db, admin.id, { disabled: false }, as(serverOwner));
    await dead(second.token);

    const third = await make();
    await removeWorkspaceMember(db, { workspaceId: a, userId: admin.id }, as(owner));
    await dead(third.token);
    expect(await listOpenInvites(db, { workspaceId: a }, T0, as(owner))).toEqual([]);
  });

  it("looks at its maker's role itself, when it is found and again when it is used", async () => {
    const { db, a, admin, outsider, owner } = await setup();
    const { token } = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(admin));
    const found = await resolveLink(db, token, T0);
    // Past the service, which would stop the link along with the role.
    await db
      .update(schema.workspaceMembers)
      .set({ role: "member" })
      .where(eq(schema.workspaceMembers.userId, admin.id));
    await expect(resolveLink(db, token, T0)).rejects.toMatchObject({ name: "InvalidLinkError" });
    await expect(joinWithInvite(db, found, outsider.id, T0)).rejects.toMatchObject({
      name: "InvalidLinkError",
    });
    await expect(acceptLink(db, found, person, T0, { cost })).rejects.toMatchObject({
      name: "InvalidLinkError",
    });
    expect(await listOpenInvites(db, { workspaceId: a }, T0, as(owner))).toEqual([]);
  });
});

describe("removing somebody", () => {
  it("ends their keys and links there for good, and leaves other workspaces alone", async () => {
    const { db, a, owner, admin } = await setup();
    const b = await insertWorkspace(db, "b");
    await db.insert(schema.workspaceMembers).values({ workspaceId: b, userId: admin.id, role: "owner" });
    const keyA = await createApiToken(db, { userId: admin.id, workspaceId: a }, "agent", T0);
    const keyB = await createApiToken(db, { userId: admin.id, workspaceId: b }, "agent", T0);
    const linkB = await createInvite(db, { workspaceId: b, role: "admin" }, T0, as(admin));

    await removeWorkspaceMember(db, { workspaceId: a, userId: admin.id }, as(owner));
    expect(await activeRoleIn(db, a, admin.id)).toBeNull();
    expect(await verifyApiToken(db, keyA.token, T0)).toBeNull();
    expect(await listAllApiTokens(db, { actorId: owner.id, workspaceId: a })).toEqual([]);
    expect(await verifyApiToken(db, keyB.token, T0)).toMatchObject({ userId: admin.id });
    expect(await inspectLink(db, linkB.token, T0)).toMatchObject({ workspaceName: "b" });

    const back = await createInvite(db, { workspaceId: a, role: "member" }, T0, as(owner));
    await joinWithInvite(db, back.token, admin.id, T0);
    expect((await memberRoles(db, a)).admin).toBe("member");
    expect(await verifyApiToken(db, keyA.token, T0)).toBeNull();
    expect(await listApiTokens(db, { userId: admin.id, workspaceId: a })).toEqual([]);
    await createApiToken(db, { userId: admin.id, workspaceId: a }, "agent", T0);
  });

  it("lets everybody but the owner leave", async () => {
    const { db, a, owner, admin, member, outsider } = await setup();
    await expect(leaveWorkspace(db, a, as(owner))).rejects.toMatchObject({
      code: "forbidden",
      message: "Make somebody else the owner before you leave",
    });
    await expect(leaveWorkspace(db, a, as(outsider))).rejects.toMatchObject(notFound);
    const key = await createApiToken(db, { userId: member.id, workspaceId: a }, "agent", T0);
    expect(await leaveWorkspace(db, a, as(member))).toEqual({ role: "member" });
    expect(await leaveWorkspace(db, a, as(admin))).toEqual({ role: "admin" });
    expect(await verifyApiToken(db, key.token, T0)).toBeNull();
    expect((await listWorkspaceMembers(db, a)).map((person) => person.username)).toEqual(["owner1"]);
  });
});
