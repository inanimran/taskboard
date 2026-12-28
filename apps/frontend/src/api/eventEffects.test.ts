import { describe, expect, it } from "vitest";
import { accountEventQueryKeys } from "./eventEffects";
import { queryKeys } from "./keys";

describe("account event refreshes", () => {
  it("refreshes only the users and own-account queries for user events", () => {
    const keys = accountEventQueryKeys("user");
    expect(keys).toEqual([queryKeys.users, queryKeys.auth, queryKeys.tokens]);
    expect(JSON.stringify(keys)).not.toContain("board");
    expect(JSON.stringify(keys)).not.toContain("task");
    expect(JSON.stringify(keys)).not.toContain("home");
    expect(JSON.stringify(keys)).not.toContain("trash");
    expect(JSON.stringify(keys)).not.toContain("activity");
  });

  it("refreshes links and keys from their id-only events and leaves other events alone", () => {
    expect(accountEventQueryKeys("user_link")).toEqual([queryKeys.users]);
    expect(accountEventQueryKeys("token")).toEqual([queryKeys.tokens]);
    expect(accountEventQueryKeys("board")).toBeNull();
    expect(accountEventQueryKeys("task")).toBeNull();
    expect(accountEventQueryKeys("comment")).toBeNull();
  });
});
