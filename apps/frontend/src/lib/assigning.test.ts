import type { UserListItem } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { avatarInitials, avatarTone, isMultiUser, questionWaitsFor, reminderRecipient } from "./assigning";

const users: UserListItem[] = [
  { id: "u1", username: "alice", disabled: false },
  { id: "u2", username: "bob", disabled: false },
  {
    id: "u3",
    username: "owner",
    disabled: false,
    email: "o@x",
    role: "owner",
    disabledAt: null,
    createdAt: "",
    lastActivityAt: null,
  },
];

describe("assigning helpers", () => {
  it("takes initials from name parts or the start of one word", () => {
    expect(avatarInitials("alice.chen")).toBe("AC");
    expect(avatarInitials("m-rossi")).toBe("MR");
    expect(avatarInitials("bob_k")).toBe("BK");
    expect(avatarInitials("inan")).toBe("IN");
    expect(avatarInitials("sarah")).toBe("SA");
    expect(avatarInitials("x")).toBe("X");
  });

  it("hashes the account id so a rename keeps the tone", () => {
    expect(avatarTone("u-alice")).toBe(avatarTone("u-alice"));
    expect(avatarTone("u-alice")).toBeGreaterThanOrEqual(0);
    expect(avatarTone("u-alice")).toBeLessThan(8);
  });

  it("counts every account, including turned-off ones, for the single-user hide rule", () => {
    expect(isMultiUser(undefined)).toBe(false);
    expect(isMultiUser([])).toBe(false);
    expect(isMultiUser([{ id: "u1", disabled: false }])).toBe(false);
    expect(
      isMultiUser([
        { id: "u1", disabled: false },
        { id: "u2", disabled: true },
      ]),
    ).toBe(true);
  });

  it("routes a reminder to the enabled assignee, then creator, then owner", () => {
    expect(
      reminderRecipient({ assigneeId: "u2", createdByUserId: "u1" }, users, { id: "u1", username: "alice" }),
    ).toEqual({ id: "u2", username: "bob" });
    const disabledBob = users.map((user) => (user.id === "u2" ? { ...user, disabled: true } : user));
    expect(
      reminderRecipient({ assigneeId: "u2", createdByUserId: "u1" }, disabledBob, {
        id: "u1",
        username: "alice",
      }),
    ).toEqual({ id: "u1", username: "alice" });
    const disabledAlice = disabledBob.map((user) => (user.id === "u1" ? { ...user, disabled: true } : user));
    expect(
      reminderRecipient({ assigneeId: "u2", createdByUserId: "u1" }, disabledAlice, {
        id: "u1",
        username: "alice",
      }),
    ).toEqual({ id: "u3", username: "owner" });
  });

  it("falls back to the owner only when it can be known", () => {
    const publicUsers = users.slice(0, 2);
    expect(
      reminderRecipient({ createdByUserId: "u1" }, publicUsers, { id: "u1", username: "alice" }),
    ).toEqual({
      id: "u1",
      username: "alice",
    });
    expect(reminderRecipient({}, publicUsers, { id: "u1", username: "alice", role: "owner" })).toEqual({
      id: "u1",
      username: "alice",
    });
    expect(reminderRecipient({}, publicUsers, { id: "u1", username: "alice", role: "member" })).toBeNull();
  });

  it("keeps the assignee's snapshot name when the people list is missing", () => {
    expect(
      reminderRecipient({ assigneeId: "u2", assignee: { id: "u2", username: "bob", disabled: false } }, [], {
        id: "u1",
        username: "alice",
      }),
    ).toEqual({ id: "u2", username: "bob" });
  });

  it("says who a question waits for, falling back from a turned-off assignee to the agent owner", () => {
    const bob = { id: "u2", username: "bob", disabled: false };
    const alice = { id: "u1", username: "alice" };
    const disabledUsers = users.map((user) => (user.id === "u2" ? { ...user, disabled: true } : user));
    expect(questionWaitsFor({ authorUserId: "u1" }, bob, users, alice)).toBe("Waits for bob");
    expect(questionWaitsFor({ authorUserId: "u1" }, { ...bob, disabled: true }, disabledUsers, alice)).toBe(
      "Waits for your answer",
    );
    const carol = { id: "u9", username: "carol" };
    expect(questionWaitsFor({ authorUserId: "u1" }, { ...bob, disabled: true }, disabledUsers, carol)).toBe(
      "Waits for alice",
    );
    expect(questionWaitsFor({ authorUserId: null }, { ...bob, disabled: true }, disabledUsers, carol)).toBe(
      "Waits for owner",
    );
    expect(questionWaitsFor({ authorUserId: null }, null, [], carol)).toBe("Waits for an answer");
  });
});
