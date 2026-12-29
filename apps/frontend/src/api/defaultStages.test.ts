import { type QueryClient, QueryObserver } from "@tanstack/react-query";
import type { DefaultStage, Settings } from "@taskboard/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hearMe, meOf, openWorkspaceFor } from "../testing";
import {
  cachedDefaultStages,
  saveDefaultStages,
  withCachedDefaultStages,
  withPendingDefaultStages,
} from "./defaultStages";
import { queryKeys } from "./keys";

const list = (...names: string[]): DefaultStage[] => names.map((name) => ({ name, color: null }));
const settings = (stages: DefaultStage[], timezone = "UTC"): Settings => ({
  personal: { timezone, timeFormat: "auto", defaultBoardId: null, agentSeenAt: null },
  shared: { timezone: "UTC", defaultStages: stages },
});

let qc: QueryClient;
let sent: { stages: DefaultStage[]; answer: () => void; fail: () => void }[];
const shown = () => cachedDefaultStages(qc)?.map((stage) => stage.name);

beforeEach(() => {
  const { api, qc: client } = openWorkspaceFor("alex");
  qc = client;
  qc.setQueryData(queryKeys.settings, settings(list("A", "B")));
  sent = [];
  vi.spyOn(api.settings, "update").mockImplementation(
    (patch) =>
      new Promise((resolve, reject) => {
        const stages = patch.shared?.defaultStages ?? [];
        sent.push({
          stages,
          answer: () => resolve(settings(stages)),
          fail: () => reject(new Error("offline")),
        });
      }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  qc.clear();
});

describe("saving the default stages", () => {
  it("shows the list at once and goes back when it could not be saved", async () => {
    const saving = saveDefaultStages(qc, list("A", "X"));
    expect(shown()).toEqual(["A", "X"]);
    sent[0]?.fail();
    await expect(saving).rejects.toThrow("offline");
    expect(shown()).toEqual(["A", "B"]);
  });

  it("takes only the stages from its answer, so a late one keeps a newer time zone", async () => {
    const saving = saveDefaultStages(qc, list("A", "X"));
    qc.setQueryData<Settings>(
      queryKeys.settings,
      (current) => current && { ...current, personal: { ...current.personal, timezone: "Asia/Karachi" } },
    );
    sent[0]?.answer();
    await saving;
    expect(shown()).toEqual(["A", "X"]);
    expect(qc.getQueryData<Settings>(queryKeys.settings)?.personal.timezone).toBe("Asia/Karachi");
  });

  it("keeps a newer list on screen when an older one lands, and goes back to that one", async () => {
    const first = saveDefaultStages(qc, list("A", "X"));
    const second = saveDefaultStages(qc, list("A", "X", "Y"));
    expect(sent).toHaveLength(1);
    sent[0]?.answer();
    await first;
    expect(shown()).toEqual(["A", "X", "Y"]);
    expect(sent[1]?.stages).toEqual(list("A", "X", "Y"));
    sent[1]?.fail();
    await expect(second).rejects.toThrow("offline");
    expect(shown()).toEqual(["A", "X"]);
  });

  it("takes other settings from the server but not its older stages while a save is on its way", async () => {
    const fromServer = settings(list("A", "B"), "Asia/Tehran");
    const saving = saveDefaultStages(qc, list("X"));
    expect(withPendingDefaultStages(qc, fromServer)).toEqual(settings(list("X"), "Asia/Tehran"));
    sent[0]?.answer();
    await saving;
    expect(withPendingDefaultStages(qc, fromServer)).toEqual(fromServer);
  });

  it("keeps the saved stages when an older answer to another change arrives late", async () => {
    const late = settings(list("A", "B"), "Asia/Tehran");
    const saving = saveDefaultStages(qc, list("X"));
    sent[0]?.answer();
    await saving;
    expect(withCachedDefaultStages(qc, late)).toEqual(settings(list("X"), "Asia/Tehran"));
    qc.clear();
    expect(withCachedDefaultStages(qc, late)).toEqual(late);
  });

  it("asks again when settings were being loaded while the save ended", async () => {
    const answers: ((loaded: Settings) => void)[] = [];
    const stop = new QueryObserver(qc, {
      queryKey: queryKeys.settings,
      queryFn: () => new Promise<Settings>((resolve) => answers.push(resolve)),
      staleTime: Number.POSITIVE_INFINITY,
    }).subscribe(() => undefined);
    const saving = saveDefaultStages(qc, list("X"));
    void qc.refetchQueries({ queryKey: queryKeys.settings });
    expect(answers).toHaveLength(1);
    sent[0]?.answer();
    await saving;
    expect(answers).toHaveLength(2);
    answers[0]?.(settings(list("A", "B")));
    answers[1]?.(settings(list("X")));
    await vi.waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(shown()).toEqual(["X"]);
    stop();
  });

  it("does not ask again when nothing was being loaded", async () => {
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const saving = saveDefaultStages(qc, list("X"));
    sent[0]?.answer();
    await saving;
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("changing accounts", () => {
  it("starts without the pending list of the last account, whose late answer changes nothing", async () => {
    const before = qc;
    const saving = saveDefaultStages(qc, list("X"));
    const fresh = settings(list("A", "B"));
    expect(withPendingDefaultStages(qc, fresh)).toEqual(settings(list("X")));
    hearMe(meOf("blair"));
    const { qc: next } = openWorkspaceFor("blair");
    expect(withPendingDefaultStages(next, fresh)).toEqual(fresh);
    next.setQueryData(queryKeys.settings, fresh);
    sent[0]?.answer();
    await saving;
    expect(next).not.toBe(before);
    expect(next.getQueryData(queryKeys.settings)).toEqual(fresh);
  });
});
