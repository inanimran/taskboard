import { dehydrate, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Req = {
  result?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
};

class FakeStore {
  data = new Map<string, unknown>();
  cleared = 0;
  get(key: string): Req {
    const req: Req = {};
    queueMicrotask(() => {
      req.result = this.data.get(key);
      req.onsuccess?.();
    });
    return req;
  }
  put(value: unknown, key: string): Req {
    this.data.set(key, value);
    return this.done();
  }
  clear(): Req {
    this.cleared += 1;
    this.data.clear();
    return this.done();
  }
  private done(): Req {
    const req: Req = {};
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
}

function installFakeIdb(store: FakeStore) {
  vi.stubGlobal("indexedDB", {
    open: () => {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        const db = {
          transaction: () => ({
            objectStore: () => store,
          }),
        };
        (req as { result?: unknown }).result = db;
        (req as { onsuccess?: () => void }).onsuccess?.();
      });
      return req;
    },
  });
}

const build = "build-1";
const auth = (id: string) => ({
  user: {
    id,
    username: id,
    email: `${id}@example.com`,
    role: "member" as const,
    disabledAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  token: null,
});

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

describe("saved cache ownership", () => {
  it("does not restore one account's cache when another account is signed in", async () => {
    const store = new FakeStore();
    installFakeIdb(store);
    const writer = new QueryClient();
    writer.setQueryData(["boards"], [{ id: "board-a", name: "Alex's board" }]);
    const state = dehydrate(writer);
    store.data.set("queries", {
      build,
      savedAt: Date.now(),
      owner: "user:alex",
      state,
    });

    const reader = new QueryClient();
    reader.setQueryData(["auth", "me"], auth("blair"));
    const { restoreCache } = await import("./persist");
    await restoreCache(reader, build);

    expect(reader.getQueryData(["boards"])).toBeUndefined();
    expect(store.cleared).toBe(1);
  });

  it("restores the cache for its own account, marked stale", async () => {
    const store = new FakeStore();
    installFakeIdb(store);
    const writer = new QueryClient();
    writer.setQueryData(["boards"], [{ id: "board-a" }]);
    store.data.set("queries", {
      build,
      savedAt: Date.now(),
      owner: "user:alex",
      state: dehydrate(writer),
    });

    const reader = new QueryClient();
    reader.setQueryData(["auth", "me"], auth("alex"));
    const { restoreCache } = await import("./persist");
    await restoreCache(reader, build);

    expect(reader.getQueryData(["boards"])).toEqual([{ id: "board-a" }]);
    expect(reader.getQueryState(["boards"])?.isInvalidated).toBe(true);
  });

  it("never writes a cache while nobody is signed in", async () => {
    const store = new FakeStore();
    installFakeIdb(store);
    vi.useFakeTimers();
    vi.stubGlobal("window", { addEventListener: () => undefined });
    vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });

    const qc = new QueryClient();
    const { persistCache } = await import("./persist");
    persistCache(qc, build);
    qc.setQueryData(["boards"], [{ id: "board-a" }]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(store.data.has("queries")).toBe(false);
  });
});
