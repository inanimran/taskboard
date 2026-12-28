import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => {
    stored.set(key, value);
  },
  removeItem: (key: string) => {
    stored.delete(key);
  },
};

const user = (id: string) => ({
  id,
  username: id,
  email: `${id}@example.com`,
  role: "member" as const,
  disabledAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
});

beforeEach(() => {
  stored.clear();
  vi.stubGlobal("localStorage", storage);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("account change listener", () => {
  it("tells listeners when another account signs in here and drops the previous account's caches", async () => {
    const { onAccountChange, queryClient } = await import("./client");
    const { queryKeys } = await import("./keys");
    const changed = vi.fn();
    const stop = onAccountChange(changed);

    queryClient.setQueryData(queryKeys.tasks(), { tasks: [] });
    queryClient.setQueryData(queryKeys.auth, { user: user("alex"), token: null });
    expect(changed).not.toHaveBeenCalled();
    expect(stored.get("taskboard-account")).toBe("user:alex");

    queryClient.setQueryData(queryKeys.auth, { user: user("blair"), token: null });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith("user:alex");
    expect(queryClient.getQueryData(queryKeys.tasks())).toBeUndefined();
    expect((queryClient.getQueryData(queryKeys.auth) as { user: { id: string } }).user.id).toBe("blair");
    expect(stored.get("taskboard-account")).toBe("user:blair");

    // The same account signing in again is not a change.
    queryClient.setQueryData(queryKeys.auth, { user: user("blair"), token: null });
    expect(changed).toHaveBeenCalledTimes(1);

    stop();
    queryClient.setQueryData(queryKeys.auth, { user: user("alex"), token: null });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
