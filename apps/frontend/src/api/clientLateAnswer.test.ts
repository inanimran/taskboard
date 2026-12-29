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

const settings = (label: string) => ({
  personal: {
    timezone: "UTC",
    timeFormat: "24h" as const,
    defaultBoardId: null,
    agentSeenAt: null,
  },
  shared: {
    timezone: "UTC",
    defaultStages: [{ name: label, color: null }],
  },
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  stored.clear();
  vi.stubGlobal("localStorage", storage);
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("answers that arrive after the account changed", () => {
  it("sends the old write but drops its answer instead of writing the new account's cache", async () => {
    let answer: (response: Response) => void = () => undefined;
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const { queryClient: account } = await import("./client");
    const { meOf, openWorkspaceFor } = await import("../testing");
    const { queryKeys } = await import("./keys");
    const { api, qc: queryClient } = openWorkspaceFor("alex");
    const alexSettings = settings("alex");
    queryClient.setQueryData(queryKeys.settings, alexSettings);

    const pendingMutation = queryClient.getMutationCache().build(queryClient, {
      mutationFn: () => new Promise<string>(() => {}),
    });
    void pendingMutation.execute(undefined);
    expect(queryClient.isMutating()).toBe(1);

    let applied = false;
    const pending = api.settings.update({ personal: { defaultBoardId: "b1" } }).then((updated) => {
      applied = true;
      queryClient.setQueryData(queryKeys.settings, updated);
    });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    account.setQueryData(queryKeys.auth, meOf("blair"));
    const blairSettings = settings("blair");
    queryClient.setQueryData(queryKeys.settings, blairSettings);
    expect(queryClient.isMutating()).toBe(0);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
    answer(new Response(JSON.stringify(settings("alex-updated")), { status: 200 }));
    await flush();
    await flush();

    expect(applied).toBe(false);
    expect(queryClient.getQueryData(queryKeys.settings)).toEqual(blairSettings);
    void pending;
  });

  it("drops old errors silently and lets the new account's requests through", async () => {
    let fail: (error: Error) => void = () => undefined;
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((_resolve, reject) => {
          fail = reject;
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const { queryClient: account, signOutLocally } = await import("./client");
    const { meOf, openWorkspaceFor } = await import("../testing");
    const { queryKeys } = await import("./keys");
    const { api } = openWorkspaceFor("alex");

    let settled = false;
    let failed = false;
    const pending = api.boards.list().then(
      () => {
        settled = true;
      },
      () => {
        failed = true;
      },
    );
    signOutLocally();
    account.setQueryData(queryKeys.auth, meOf("blair"));
    fail(new Error("offline"));
    await flush();
    await flush();
    expect(settled).toBe(false);
    expect(failed).toBe(false);
    void pending;

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(settings("blair")), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(openWorkspaceFor("blair").api.settings.get()).resolves.toEqual(settings("blair"));
  });

  it("keeps pending work when the same person signs in again after an expired session", async () => {
    let answer: (response: Response) => void = () => undefined;
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const { queryClient: account, signOutLocally } = await import("./client");
    const { meOf, openWorkspaceFor } = await import("../testing");
    const { queryKeys } = await import("./keys");
    const { api, qc: queryClient } = openWorkspaceFor("alex");
    const pendingMutation = queryClient.getMutationCache().build(queryClient, {
      mutationFn: () => new Promise<string>(() => {}),
    });
    void pendingMutation.execute(undefined);

    let applied = false;
    const pending = api.settings.update({ personal: { defaultBoardId: "b1" } }).then((updated) => {
      applied = true;
      queryClient.setQueryData(queryKeys.settings, updated);
    });

    await flush();
    signOutLocally();
    account.setQueryData(queryKeys.auth, meOf("alex"));
    expect(queryClient.isMutating()).toBe(1);
    expect(queryClient.getMutationCache().getAll()).toContain(pendingMutation);

    answer(new Response(JSON.stringify(settings("alex-updated")), { status: 200 }));
    await flush();
    await flush();
    expect(applied).toBe(true);
    expect(queryClient.getQueryData(queryKeys.settings)).toEqual(settings("alex-updated"));
    void pending;
  });
});
