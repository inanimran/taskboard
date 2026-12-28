import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";

class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? (this[key] as string) : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}

const vars = {
  input: { title: "Buy milk", boardId: "b1" },
  board: { id: "b1", key: "WEB", name: "Website" },
  labels: [],
  tz: "UTC",
} as unknown as QuickCreateVars;

const user = (id: string) => ({
  id,
  username: id,
  email: `${id}@example.com`,
  role: "member" as const,
  disabledAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
});

beforeEach(() => {
  vi.stubGlobal("sessionStorage", new FakeStorage());
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("failed adds on account change", () => {
  it("drops the previous account's failed adds when another account signs in here", async () => {
    const { queryClient } = await import("../../api/client");
    const { queryKeys } = await import("../../api/keys");
    const failedAdds = await import("./failedAdds");

    failedAdds.keepFailedAdd({ place: "home", text: "Buy milk", message: "offline", vars });
    expect(failedAdds.hasFailedAdds()).toBe(true);

    queryClient.setQueryData(queryKeys.auth, { user: user("alex"), token: null });
    queryClient.setQueryData(queryKeys.auth, { user: user("blair"), token: null });

    expect(failedAdds.hasFailedAdds()).toBe(false);
    expect(sessionStorage.getItem("taskboard-failed-adds")).toBe("[]");
  });
});
