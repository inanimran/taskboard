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
  getAllKeys(): Req {
    const req: Req = {};
    queueMicrotask(() => {
      req.result = [...this.data.keys()];
      req.onsuccess?.();
    });
    return req;
  }
  delete(key: string): Req {
    this.data.delete(key);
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
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

/** The modules of a fresh page load, saving to and restoring from `store`. */
async function load(store: FakeStore) {
  installFakeIdb(store);
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
  const persist = await import("./persist");
  const { openScope } = await import("./scope");
  const testing = await import("../testing");
  persist.persistCaches(build);
  return { ...persist, ...testing, openScope };
}

/** What an earlier page load saved under `key`. */
function saved(boardId: string) {
  const writer = new QueryClient();
  writer.setQueryData(["boards"], [{ id: boardId }]);
  return { build, savedAt: Date.now(), state: dehydrate(writer) };
}

describe("the saved copy of a workspace", () => {
  it("only comes back in its own workspace and for its own person, marked stale", async () => {
    const store = new FakeStore();
    store.data.set("queries:user:alex:w1", saved("work"));
    store.data.set("queries:user:alex:w2", saved("home"));
    const { hearMe, meOf, workspaceOf, openScope, restoreScope } = await load(store);
    const both = [workspaceOf("w1"), workspaceOf("w2"), workspaceOf("w3")];
    hearMe(meOf("alex", both));
    const [work, home, other] = ["w1", "w2", "w3"].map((id) => openScope("user:alex", id));
    await Promise.all([work, home, other].map((scope) => scope && restoreScope(scope)));
    expect(work?.qc.getQueryData(["boards"])).toEqual([{ id: "work" }]);
    expect(work?.qc.getQueryState(["boards"])?.isInvalidated).toBe(true);
    expect(home?.qc.getQueryData(["boards"])).toEqual([{ id: "home" }]);
    expect(other?.qc.getQueryData(["boards"])).toBeUndefined();

    hearMe(meOf("blair", both));
    const blairs = openScope("user:blair", "w1");
    await restoreScope(blairs);
    expect(blairs.qc.getQueryData(["boards"])).toBeUndefined();
    expect(store.cleared).toBe(1);
  });

  it("is not read by another build", async () => {
    const store = new FakeStore();
    store.data.set("queries:user:alex:w1", { ...saved("work"), build: "older" });
    const { openWorkspaceFor, restoreScope } = await load(store);
    const scope = openWorkspaceFor("alex");
    await restoreScope(scope);
    expect(scope.qc.getQueryData(["boards"])).toBeUndefined();
    expect(store.data.size).toBe(0);
  });

  it("is saved per workspace, and goes with the workspace the person lost", async () => {
    const store = new FakeStore();
    vi.useFakeTimers();
    const { hearMe, meOf, workspaceOf, openScope } = await load(store);
    const [w1, w2] = [workspaceOf("w1"), workspaceOf("w2")];
    hearMe(meOf("alex", [w1, w2]));
    const [work, home] = [openScope("user:alex", "w1"), openScope("user:alex", "w2")];
    work.qc.setQueryData(["boards"], [{ id: "work" }]);
    home.qc.setQueryData(["boards"], [{ id: "home" }]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect([...store.data.keys()].sort()).toEqual(["queries:user:alex:w1", "queries:user:alex:w2"]);
    expect(JSON.stringify(store.data.get("queries:user:alex:w1"))).not.toContain('"home"');

    work.qc.setQueryData(["boards"], [{ id: "newer" }]);
    hearMe(meOf("alex", [w2]));
    await vi.advanceTimersByTimeAsync(1_100);
    expect([...store.data.keys()]).toEqual(["queries:user:alex:w2"]);
    // The page that still shows it may change what it holds.
    work.qc.setQueryData(["boards"], [{ id: "newest" }]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect([...store.data.keys()]).toEqual(["queries:user:alex:w2"]);
  });

  it("goes when the workspace was lost while the browser was closed", async () => {
    const store = new FakeStore();
    store.data.set("queries:user:alex:w1", saved("work"));
    store.data.set("queries:user:alex:w2", saved("home"));
    const { hearMe, meOf, workspaceOf } = await load(store);
    hearMe(meOf("alex", [workspaceOf("w2")]));
    await vi.waitFor(() => expect([...store.data.keys()]).toEqual(["queries:user:alex:w2"]));
  });

  it("is never written while nobody is signed in", async () => {
    const store = new FakeStore();
    vi.useFakeTimers();
    const { openScope } = await load(store);
    openScope("user:alex", "w1").qc.setQueryData(["boards"], [{ id: "work" }]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(store.data.size).toBe(0);
  });
});
