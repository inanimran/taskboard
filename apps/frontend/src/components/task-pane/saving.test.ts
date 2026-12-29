import type { Task } from "@taskboard/client";
import { expect, it } from "vitest";
import { currentRequestGeneration, signOutLocally } from "../../api/client";
import { queryKeys } from "../../api/keys";
import { openWorkspaceFor } from "../../testing";
import { storeKeepaliveResult } from "./saving";

const saved = (id: string, title: string) =>
  ({ id, identifier: "WEB-1", title, notes: "notes", updatedAt: "2026-03-02T12:00:00.000Z" }) as Task;

it("does not store a keepalive answer that arrived after the account changed", () => {
  const { qc: queryClient } = openWorkspaceFor("alex");
  const result = saved("t-save", "mine");
  queryClient.setQueryData(queryKeys.task(result.id), result);
  const generation = currentRequestGeneration();
  signOutLocally(true);
  const sentinel = saved("t-save", "other account");
  queryClient.setQueryData(queryKeys.task(result.id), sentinel);
  queryClient.setQueryData(queryKeys.task(result.identifier), sentinel);
  expect(storeKeepaliveResult(queryClient, result, "title", generation)).toBe("mine");
  expect(queryClient.getQueryData(queryKeys.task(result.id))).toEqual(sentinel);
  expect(queryClient.getQueryData(queryKeys.task(result.identifier))).toEqual(sentinel);

  const fresh = saved("t-save", "fresh");
  expect(storeKeepaliveResult(queryClient, fresh, "title", currentRequestGeneration())).toBe("fresh");
  expect(queryClient.getQueryData(queryKeys.task(fresh.id))).toEqual(fresh);
  expect(queryClient.getQueryData(queryKeys.task(fresh.identifier))).toEqual(fresh);
});
