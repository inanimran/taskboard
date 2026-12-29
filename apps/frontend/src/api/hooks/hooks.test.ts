import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openWorkspaceFor } from "../../testing";
import { api } from "../client";
import { queryKeys } from "../keys";
import { useChangeEmail, useChangeUsername } from "./auth";
import { useNextDatedTask } from "./home";
import { useSetAccountPassword, useUpdateAccount } from "./server";

function Caller({ call }: { call: () => void }) {
  call();
  return null;
}

/** What a hook returns when a component calls it. */
function callHook<T>(qc: QueryClient, hook: () => T): T {
  const result: { current?: T } = {};
  const call = () => {
    result.current = hook();
  };
  renderToString(createElement(QueryClientProvider, { client: qc }, createElement(Caller, { call })));
  return result.current as T;
}

afterEach(() => vi.restoreAllMocks());

describe("the tab that changed an account", () => {
  const account = {
    users: queryKeys.users,
    invites: queryKeys.invites,
    tokens: queryKeys.tokensAll,
  };
  const onTasks = {
    home: queryKeys.home(),
    tasks: queryKeys.tasks({ status: "open" }),
    calendar: queryKeys.calendar({ from: "2026-03-01", to: "2026-03-31" }),
    activityUnseen: queryKeys.activityUnseen,
    board: queryKeys.boardCards("b1", {}),
    task: queryKeys.task("t1"),
  };
  const others = { settings: queryKeys.settings, trash: queryKeys.trash() };

  /** The names of the cached queries that `change` marks for a refresh. */
  async function refreshedBy(change: (qc: QueryClient) => Promise<unknown>): Promise<string[]> {
    const { qc } = openWorkspaceFor("u1");
    const all = { ...account, ...onTasks, ...others };
    for (const key of Object.values(all)) qc.setQueryData(key, []);
    await change(qc);
    return Object.entries(all).flatMap(([name, key]) => (qc.getQueryState(key)?.isInvalidated ? [name] : []));
  }

  it("refreshes the people and every task view after a rename, a role change or turning somebody off", async () => {
    const everything = [...Object.keys(account), ...Object.keys(onTasks)];
    vi.spyOn(api.server.accounts, "update").mockResolvedValue({} as never);
    vi.spyOn(api.auth, "changeUsername").mockResolvedValue({
      user: { id: "u1" },
      token: null,
      workspaces: [{ id: "w1", archivedAt: null }],
    } as never);
    expect(
      await refreshedBy((qc) =>
        callHook(qc, useUpdateAccount).mutateAsync({ id: "u2", patch: { disabled: true } }),
      ),
    ).toEqual(everything);
    expect(
      await refreshedBy((qc) =>
        callHook(qc, useChangeUsername).mutateAsync({ current: "secret", username: "alice2" }),
      ),
    ).toEqual(everything);
  });

  it("refreshes only the account lists after a new password or email", async () => {
    vi.spyOn(api.server.accounts, "setPassword").mockResolvedValue({} as never);
    vi.spyOn(api.auth, "changeEmail").mockResolvedValue({
      user: { id: "u1" },
      token: null,
      workspaces: [{ id: "w1", archivedAt: null }],
    } as never);
    // Somebody else's password shows nowhere in the workspace.
    expect(
      await refreshedBy((qc) =>
        callHook(qc, useSetAccountPassword).mutateAsync({ id: "u2", password: "new password" }),
      ),
    ).toEqual([]);
    expect(
      await refreshedBy((qc) =>
        callHook(qc, useChangeEmail).mutateAsync({ current: "secret", email: "a@example.com" }),
      ),
    ).toEqual(Object.keys(account));
  });
});

it("asks only for my own or unassigned tasks for Next up on Home", async () => {
  const { api: workspaceApi, qc } = openWorkspaceFor("u1");
  qc.clear();
  const list = vi.spyOn(workspaceApi.tasks, "list").mockResolvedValue({ tasks: [], total: 0 });
  callHook(qc, () => useNextDatedTask("2026-03-03", true));
  await qc.getQueryCache().find({ queryKey: queryKeys.tasks(), exact: false })?.fetch();
  expect(list).toHaveBeenCalledWith({
    status: "open",
    dueFrom: "2026-03-03",
    assigneeId: ["me", "unassigned"],
    limit: 1,
  });
});
