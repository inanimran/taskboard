import { describe, expect, it } from "vitest";
import { keptAccountKey } from "./accountKey";

const me = (id: string) => ({
  user: {
    id,
    username: id,
    email: `${id}@example.com`,
    role: "member" as const,
    serverRole: "member" as const,
    disabledAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  token: null,
});

describe("signed-in tree key", () => {
  it("changes for another account but stays the same across an expired-session gap", () => {
    const first = keptAccountKey(null, me("alex"));
    expect(first).toBe("user:alex");
    expect(keptAccountKey(first, null)).toBe("user:alex");
    expect(keptAccountKey(keptAccountKey(first, null), me("alex"))).toBe("user:alex");
    expect(keptAccountKey(first, me("blair"))).toBe("user:blair");
  });
});
