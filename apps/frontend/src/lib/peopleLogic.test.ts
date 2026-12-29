import type { UserRole } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import {
  accountActions,
  activeKeyCount,
  filterPeople,
  formatLinkExpiry,
  linkIsOpen,
  memberActions,
  memberScope,
  ownedWorkspacesText,
  type PersonLike,
  peopleCounts,
  sortPeople,
} from "./peopleLogic";

const person = (username: string, role: PersonLike["role"], disabled = false): PersonLike => ({
  id: username,
  username,
  email: `${username}@example.com`,
  role,
  disabled,
});

describe("people ordering and filtering", () => {
  const people = [
    person("anna", "member"),
    person("bob", "admin"),
    person("owner", "owner"),
    person("zoe", "admin"),
    person("alex", "member"),
    person("off-bob", "owner", true),
    person("off-alex", "member", true),
  ];

  it("sorts active owner, admins A-Z, members A-Z, then turned-off people A-Z", () => {
    expect(sortPeople(people).map((user) => user.username)).toEqual([
      "owner",
      "bob",
      "zoe",
      "alex",
      "anna",
      "off-alex",
      "off-bob",
    ]);
    expect(people.map((user) => user.username)[0]).toBe("anna");
  });

  it("counts and filters by search and status", () => {
    expect(peopleCounts(people)).toEqual({ total: 7, active: 5, off: 2 });
    expect(filterPeople(people, { search: "alex", filter: "all" }).map((u) => u.username)).toEqual([
      "alex",
      "off-alex",
    ]);
    expect(filterPeople(people, { search: "example", filter: "active" })).toHaveLength(5);
    expect(filterPeople(people, { search: "bob", filter: "off" }).map((u) => u.username)).toEqual([
      "off-bob",
    ]);
    expect(filterPeople(people, { search: "nobody", filter: "all" })).toEqual([]);
  });
});

describe("what somebody can do about a member", () => {
  const target = (role: UserRole, serverRole: UserRole = "member", disabled = false) => ({
    id: "target",
    role,
    serverRole,
    disabled,
  });
  const actor = (role: UserRole, serverRole: UserRole = "member") => ({ id: "me", role, serverRole });

  it("follows the roles in the workspace: owners manage everybody else, admins only members", () => {
    expect(memberActions(actor("owner"), target("admin"))).toMatchObject({ role: true, handOver: true });
    expect(memberActions(actor("admin"), target("member"))).toMatchObject({
      role: false,
      handOver: false,
      keys: true,
      remove: true,
    });
    expect(memberActions(actor("admin"), target("admin"))).toBeNull();
    expect(memberActions(actor("admin"), target("owner"))).toBeNull();
    expect(memberActions(actor("member"), target("member"))).toBeNull();
    expect(memberActions(actor("owner"), { ...target("member"), id: "me" })).toBeNull();
  });

  it("gives a role on the server no say in the workspace, and the other way round", () => {
    expect(memberActions(actor("member", "owner"), target("member"))).toBeNull();
    expect(memberActions(actor("owner", "member"), target("member"))?.account).toBe(false);
    expect(memberActions(actor("admin", "admin"), target("member", "admin"))?.account).toBe(false);
    expect(memberActions(actor("admin", "admin"), target("member", "member"))?.account).toBe(true);
  });

  it("never hands the workspace to somebody who is turned off", () => {
    expect(memberActions(actor("owner"), target("member", "member", true))?.handOver).toBe(false);
  });

  it("says in one line what somebody cannot do", () => {
    const admins = "You can manage members. Only the workspace owner can manage admins.";
    const accounts = "Passwords and accounts are managed by a server admin.";
    expect(memberScope("admin", "admin")).toBe(admins);
    expect(memberScope("admin", "member")).toBe(`${admins} ${accounts}`);
    expect(memberScope("owner", "member")).toBe(accounts);
    expect(memberScope("owner", "owner")).toBeNull();
  });
});

describe("what somebody can do about an account", () => {
  const account = (serverRole: UserRole, disabled = false) => ({ id: "target", serverRole, disabled });

  it("follows the roles on the server", () => {
    const owner = { id: "me", serverRole: "owner" } as const;
    const admin = { id: "me", serverRole: "admin" } as const;
    expect(accountActions(owner, account("admin"))).toMatchObject({ role: true, turnOff: true });
    expect(accountActions(admin, account("member"))).toMatchObject({ role: false, turnOff: true });
    expect(accountActions(admin, account("admin"))).toBeNull();
    expect(accountActions(admin, account("owner"))).toBeNull();
    expect(accountActions({ id: "me", serverRole: "member" }, account("member"))).toBeNull();
    expect(accountActions(owner, { ...account("member"), id: "me" })).toBeNull();
  });

  it("offers to turn an account on again, and no reset link before that", () => {
    expect(accountActions({ id: "me", serverRole: "owner" }, account("member", true))).toMatchObject({
      turnOff: false,
      resetLinkDisabledReason: "Turn on first",
    });
  });

  it("names the workspaces that lose their owner", () => {
    expect(ownedWorkspacesText([])).toBeNull();
    expect(ownedWorkspacesText(["Work"])).toContain("They own Work.");
    expect(ownedWorkspacesText(["Work", "Home"])).toContain("They own 2 workspaces.");
  });
});

describe("link and key helpers", () => {
  const now = new Date("2026-12-28T12:00:00.000Z");

  it("formats expiry in whole days, at least one", () => {
    expect(formatLinkExpiry("2027-01-04T12:00:00.000Z", now)).toBe("Expires in 7 days");
    expect(formatLinkExpiry("2027-01-03T11:00:00.000Z", now)).toBe("Expires in 6 days");
    expect(formatLinkExpiry("2026-12-28T12:00:00.000Z", now)).toBe("Expires in 1 day");
  });

  it("treats used, revoked and expired links as closed", () => {
    expect(linkIsOpen({ expiresAt: "2027-01-01T00:00:00.000Z", usedAt: null, revokedAt: null }, now)).toBe(
      true,
    );
    expect(linkIsOpen({ expiresAt: "2027-01-01T00:00:00.000Z", usedAt: "x", revokedAt: null }, now)).toBe(
      false,
    );
    expect(linkIsOpen({ expiresAt: "2027-01-01T00:00:00.000Z", usedAt: null, revokedAt: "x" }, now)).toBe(
      false,
    );
    expect(linkIsOpen({ expiresAt: "2026-12-27T00:00:00.000Z", usedAt: null, revokedAt: null }, now)).toBe(
      false,
    );
  });

  it("counts only a person's active keys", () => {
    expect(
      activeKeyCount(
        [
          { userId: "a", revokedAt: null },
          { userId: "a", revokedAt: "x" },
          { userId: "b", revokedAt: null },
        ],
        "a",
      ),
    ).toBe(1);
  });
});
