import type { Db } from "@taskboard/database";
import { passwordResetLinks } from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createInvite, revokeInvite } from "./invites";
import { changeMemberRole, removeWorkspaceMember } from "./members";
import { createResetLink, revokeResetLink } from "./resetLinks";
import { TEST_COST as cost, insertPerson, insertWorkspace } from "./testing";
import { createApiToken, listAllApiTokens, revokeAnyApiToken } from "./tokens";
import { adminSetUserPassword, type User, updateUserAdmin } from "./users";

/**
 * Every role against every other one. An account here is named after its two roles, first the one on
 * the server, then the one in the workspace; "none" is somebody who is not in it.
 */
// Hundreds of small transactions each; more than the usual limit when the machine is busy.
vi.setConfig({ testTimeout: 30_000 });
const T0 = new Date("2026-01-02T03:04:05.000Z");
const SERVER = ["owner", "admin", "member"] as const;
const WORKSPACE = ["owner", "admin", "member", "none"] as const;
type Pair = `${(typeof SERVER)[number]}/${(typeof WORKSPACE)[number]}`;

/** Two people for each pair that can exist twice, so that everybody also meets an equal. */
let db: Db;
let workspaceId: string;
const people: { user: User; pair: Pair; key: string | null; reset: string | null }[] = [];

type Person = (typeof people)[number];
const serverRole = (person: Person) => person.pair.split("/")[0];
const role = (person: Person) => person.pair.split("/")[1];

beforeAll(async () => {
  ({ db } = await useTestDb());
  workspaceId = await insertWorkspace(db, "a");
  const add = async (pair: Pair, copy: string) => {
    const [server, workspace] = pair.split("/") as [(typeof SERVER)[number], (typeof WORKSPACE)[number]];
    const user = await insertPerson(db, `${server}.${workspace}.${copy}`, {
      serverRole: server,
      in: workspace === "none" ? {} : { [workspaceId]: workspace },
    });
    const key =
      workspace === "none"
        ? null
        : (await createApiToken(db, { userId: user.id, workspaceId }, "agent", T0)).record.id;
    people.push({ user, pair, key, reset: null });
  };
  // One owner on the server and one in the workspace is all there can be.
  for (const pair of [
    "owner/admin",
    "admin/owner",
    "admin/admin",
    "admin/member",
    "admin/none",
    "member/admin",
    "member/member",
    "member/none",
  ] as const) {
    await add(pair, "1");
    if (!pair.includes("owner")) await add(pair, "2");
  }
});

/** "yes", or the code it is refused with. Whatever it does is taken back. */
async function outcome(call: (db: Db) => Promise<unknown>): Promise<string> {
  const undo = new Error("undo");
  try {
    await db.transaction(async (tx) => {
      await call(tx as unknown as Db);
      throw undo;
    });
  } catch (err) {
    return err === undo ? "yes" : ((err as { code?: string }).code ?? String(err));
  }
  throw new Error("not undone");
}

/** Who may manage whom, on the server and in a workspace alike: written out, not taken from the code. */
const BELOW: Record<string, string[]> = {
  owner: ["admin", "member"],
  admin: ["member"],
  member: [],
  none: [],
};
const below = (actor: string | undefined, target: string | undefined) =>
  BELOW[actor ?? ""]?.includes(target ?? "") ?? false;

async function compare(
  expected: (actor: Person, target: Person) => string,
  call: (db: Db, actor: Person, target: Person) => Promise<unknown>,
): Promise<void> {
  const wrong: string[] = [];
  for (const actor of people) {
    for (const target of people) {
      const found = await outcome((tx) => call(tx, actor, target));
      const wanted = expected(actor, target);
      if (found !== wanted)
        wrong.push(`${actor.user.username} > ${target.user.username}: ${found}, not ${wanted}`);
    }
  }
  expect(wrong).toEqual([]);
}

describe("in a workspace only the role there counts", () => {
  const inWorkspace = (next?: string) => (actor: Person, target: Person) => {
    if (role(actor) === "none") return "not_found";
    if (role(actor) === "member") return "forbidden";
    if (role(target) === "none") return "not_found";
    return below(role(actor), role(target)) && (!next || below(role(actor), next)) ? "yes" : "forbidden";
  };

  it.each(["admin", "member"])("for making somebody an %s", async (next) => {
    await compare(inWorkspace(next), (db, actor, target) =>
      changeMemberRole(db, { workspaceId, userId: target.user.id, role: next }, { actorId: actor.user.id }),
    );
  });

  it("for removing somebody", async () => {
    await compare(inWorkspace(), (db, actor, target) =>
      removeWorkspaceMember(db, { workspaceId, userId: target.user.id }, { actorId: actor.user.id }),
    );
  });

  it("for removing somebody's key", async () => {
    await compare(
      (actor, target) => {
        if (role(actor) === "none") return "not_found";
        if (target.key === null) return "yes";
        return actor === target || below(role(actor), role(target)) ? "yes" : "forbidden";
      },
      async (db, actor, target) => {
        const id = target.key ?? "missing";
        const { revoked } = await revokeAnyApiToken(db, { actorId: actor.user.id, workspaceId, id }, T0);
        expect(revoked).toBe(target.key !== null);
      },
    );
  });

  it("for seeing keys: one's own and those of people below", async () => {
    for (const actor of people) {
      if (!["owner", "admin"].includes(role(actor) ?? "")) continue;
      const listed = await listAllApiTokens(db, { actorId: actor.user.id, workspaceId });
      const visible = people.filter(
        (person) => person.key && (person === actor || below(role(actor), role(person))),
      );
      expect(listed.map((key) => key.username).sort(), actor.pair).toEqual(
        visible.map((person) => person.user.username).sort(),
      );
    }
  });

  it.each(["admin", "member"])("for making and stopping a link for an %s", async (aim) => {
    const maker = people.find((person) => role(person) === "owner") as Person;
    const { record } = await createInvite(db, { workspaceId, role: aim }, T0, { actorId: maker.user.id });
    for (const actor of people) {
      const opts = { actorId: actor.user.id };
      const wanted = role(actor) === "none" ? "not_found" : below(role(actor), aim) ? "yes" : "forbidden";
      expect(await outcome((tx) => createInvite(tx, { workspaceId, role: aim }, T0, opts)), actor.pair).toBe(
        wanted,
      );
      expect(
        await outcome((tx) => revokeInvite(tx, { workspaceId, id: record.id }, T0, opts)),
        actor.pair,
      ).toBe(wanted);
    }
  });
});

describe("on the server only the role there counts", () => {
  const onServer = (actor: Person, target: Person) =>
    below(serverRole(actor), serverRole(target)) ? "yes" : "forbidden";

  it.each([{ username: "renamed" }, { email: "new@example.com" }, { disabled: true }])(
    "for changing an account: %o",
    async (patch) => {
      await compare(onServer, (db, actor, target) =>
        updateUserAdmin(db, target.user.id, patch, { actorId: actor.user.id }),
      );
    },
  );

  it.each(["admin", "member"])("for making somebody an %s of the server", async (next) => {
    await compare(
      (actor, target) => (below(serverRole(actor), next) ? onServer(actor, target) : "forbidden"),
      (db, actor, target) => updateUserAdmin(db, target.user.id, { role: next }, { actorId: actor.user.id }),
    );
  });

  it("for a password", async () => {
    // Hashing makes this slow, so one of each pair is enough.
    const some = people.filter((person) => person.user.username.endsWith(".1"));
    for (const actor of some) {
      for (const target of some) {
        const opts = { actorId: actor.user.id, cost };
        const found = await outcome((tx) => adminSetUserPassword(tx, target.user.id, "new password", opts));
        expect(found, `${actor.pair} > ${target.pair}`).toBe(onServer(actor, target));
      }
    }
  });

  it("for making and stopping a password link", async () => {
    await compare(onServer, (db, actor, target) =>
      createResetLink(db, target.user.id, T0, { actorId: actor.user.id }),
    );
    const serverOwner = people.find((person) => serverRole(person) === "owner") as Person;
    for (const target of people) {
      if (target === serverOwner) continue;
      target.reset = (
        await createResetLink(db, target.user.id, T0, { actorId: serverOwner.user.id })
      ).record.id;
    }
    await compare(
      (actor, target) =>
        target.reset === null && serverRole(actor) !== "member" ? "yes" : onServer(actor, target),
      (db, actor, target) => revokeResetLink(db, target.reset ?? "missing", T0, { actorId: actor.user.id }),
    );
    expect(await db.select().from(passwordResetLinks)).toHaveLength(people.length - 1);
  });
});
