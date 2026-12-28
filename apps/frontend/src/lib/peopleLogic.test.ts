import { describe, expect, it } from "vitest";
import {
  activeKeyCount,
  canManagePerson,
  filterPeople,
  formatLinkExpiry,
  linkIsOpen,
  type PersonLike,
  peopleCounts,
  personActions,
  sortPeople,
} from "./peopleLogic";

const person = (
  username: string,
  role: PersonLike["role"],
  disabled = false,
  lastActivityAt: string | null = null,
): PersonLike => ({
  id: username,
  username,
  email: `${username}@example.com`,
  role,
  disabled,
  lastActivityAt,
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

describe("person actions by role", () => {
  const owner = person("owner", "owner");
  const admin = person("admin", "admin");
  const member = person("member", "member");
  const offMember = person("off", "member", true);

  it("hides the menu for your own row, the owner, and roles you cannot manage", () => {
    expect(canManagePerson("owner", "owner", admin)).toBe(true);
    expect(canManagePerson("owner", "owner", member)).toBe(true);
    expect(canManagePerson("owner", "owner", owner)).toBe(false);
    expect(canManagePerson("owner", "owner", { ...member, id: "owner" })).toBe(false);
    expect(canManagePerson("admin", "admin", member)).toBe(true);
    expect(canManagePerson("admin", "admin", admin)).toBe(false);
    expect(canManagePerson("admin", "admin", owner)).toBe(false);
    expect(canManagePerson("member", "member", member)).toBe(false);
    expect(personActions("admin", "admin", admin)).toBeNull();
    expect(personActions("owner", "owner", { ...member, id: "owner" })).toBeNull();
  });

  it("lets only the owner change roles and shows turn-off or turn-on by state", () => {
    const ownerOnAdmin = personActions("owner", "owner", admin);
    expect(ownerOnAdmin).toMatchObject({
      edit: true,
      role: true,
      password: true,
      keys: true,
      turnOff: true,
      turnOn: false,
    });
    const ownerOnMember = personActions("owner", "owner", member);
    expect(ownerOnMember).toMatchObject({ edit: true, role: true, turnOff: true, turnOn: false });
    const adminOnMember = personActions("admin", "admin", member);
    expect(adminOnMember).toMatchObject({
      edit: true,
      role: false,
      password: true,
      keys: true,
      turnOff: true,
    });
    const off = personActions("owner", "owner", offMember);
    expect(off).toMatchObject({
      resetLink: false,
      resetLinkDisabledReason: "Turn on first",
      turnOff: false,
      turnOn: true,
    });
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
