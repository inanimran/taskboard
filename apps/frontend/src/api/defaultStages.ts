import type { QueryClient } from "@tanstack/react-query";
import type { DefaultStage, Settings } from "@taskboard/client";
import { queryKeys } from "./keys";
import { createLatestSender } from "./latestSender";
import { apiOf } from "./scope";

type StagesState = {
  sender: ReturnType<typeof makeSender>;
  /** What the server last had while newer lists are on their way: what a failure goes back to. */
  saved: DefaultStage[] | undefined;
};

const makeSender = (qc: QueryClient) =>
  createLatestSender((defaultStages: DefaultStage[]) =>
    apiOf(qc).settings.update({ shared: { defaultStages } }),
  );
const states = new WeakMap<QueryClient, StagesState>();

function stateOf(qc: QueryClient): StagesState {
  let state = states.get(qc);
  if (!state) {
    state = { sender: makeSender(qc), saved: undefined };
    states.set(qc, state);
  }
  return state;
}

export const cachedDefaultStages = (qc: QueryClient) =>
  qc.getQueryData<Settings>(queryKeys.settings)?.shared.defaultStages;

/** Whether the list on screen is newer than the one on the server. */
export const hasPendingDefaultStages = (qc: QueryClient) => states.get(qc)?.saved !== undefined;

function withStages(settings: Settings, defaultStages: DefaultStage[]): Settings {
  return { ...settings, shared: { ...settings.shared, defaultStages } };
}

/** Settings from the server, with the stages on screen while those are still on their way. */
export function withPendingDefaultStages(qc: QueryClient, settings: Settings): Settings {
  const shown = hasPendingDefaultStages(qc) ? cachedDefaultStages(qc) : undefined;
  return shown ? withStages(settings, shown) : settings;
}

/**
 * Settings from a change to something else, with the stages already here: answers can arrive out of
 * order, so the ones in it may be older.
 */
export const withCachedDefaultStages = (qc: QueryClient, settings: Settings): Settings =>
  withStages(settings, cachedDefaultStages(qc) ?? settings.shared.defaultStages);

/**
 * Saves the stages new boards start with. The list shows at once, in the tick of the call, and goes
 * back to the last saved one before this rejects.
 */
export async function saveDefaultStages(qc: QueryClient, stages: DefaultStage[]): Promise<void> {
  const show = (defaultStages: DefaultStage[]) =>
    qc.setQueryData<Settings>(
      queryKeys.settings,
      (settings) => settings && withStages(settings, defaultStages),
    );

  const state = stateOf(qc);
  void qc.cancelQueries({ queryKey: queryKeys.settings });
  state.saved ??= cachedDefaultStages(qc);
  show(stages);
  try {
    const updated = await state.sender.push(stages);
    if (state.sender.isBusy()) {
      state.saved = updated.shared.defaultStages;
      return;
    }
    state.saved = undefined;
    // Only the stages come from this answer; a late one must not bring back an older time zone.
    show(updated.shared.defaultStages);
    // An answer still on its way may be from before this save.
    if (qc.isFetching({ queryKey: queryKeys.settings })) {
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    }
  } catch (error) {
    if (state.saved) show(state.saved);
    state.saved = undefined;
    void qc.invalidateQueries({ queryKey: queryKeys.settings });
    throw error;
  }
}
