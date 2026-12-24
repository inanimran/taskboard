import type { QueryClient } from "@tanstack/react-query";
import type { DefaultStage, Settings } from "@taskboard/client";
import { api } from "./client";
import { queryKeys } from "./keys";
import { createLatestSender } from "./latestSender";

const sender = createLatestSender((defaultStages: DefaultStage[]) => api.settings.update({ defaultStages }));
/** What the server last had while newer lists are on their way: what a failure goes back to. */
let savedStages: DefaultStage[] | undefined;

export const cachedDefaultStages = (qc: QueryClient) =>
  qc.getQueryData<Settings>(queryKeys.settings)?.defaultStages;

/** Whether the list on screen is newer than the one on the server. */
export const hasPendingDefaultStages = () => savedStages !== undefined;

/** Settings from the server, with the stages on screen while those are still on their way. */
export function withPendingDefaultStages(qc: QueryClient, settings: Settings): Settings {
  const shown = hasPendingDefaultStages() ? cachedDefaultStages(qc) : undefined;
  return shown ? { ...settings, defaultStages: shown } : settings;
}

/**
 * Settings from a change to something else, with the stages already here: answers can arrive out of
 * order, so the ones in it may be older.
 */
export const withCachedDefaultStages = (qc: QueryClient, settings: Settings): Settings => ({
  ...settings,
  defaultStages: cachedDefaultStages(qc) ?? settings.defaultStages,
});

/**
 * Saves the stages new boards start with. The list shows at once, in the tick of the call, and goes
 * back to the last saved one before this rejects.
 */
export async function saveDefaultStages(qc: QueryClient, stages: DefaultStage[]): Promise<void> {
  const show = (defaultStages: DefaultStage[]) =>
    qc.setQueryData<Settings>(queryKeys.settings, (settings) => settings && { ...settings, defaultStages });

  void qc.cancelQueries({ queryKey: queryKeys.settings });
  savedStages ??= cachedDefaultStages(qc);
  show(stages);
  try {
    const updated = await sender.push(stages);
    if (sender.isBusy()) {
      savedStages = updated.defaultStages;
      return;
    }
    savedStages = undefined;
    // Only the stages come from this answer; a late one must not bring back an older time zone.
    show(updated.defaultStages);
    // An answer still on its way may be from before this save.
    if (qc.isFetching({ queryKey: queryKeys.settings })) {
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    }
  } catch (error) {
    if (savedStages) show(savedStages);
    savedStages = undefined;
    void qc.invalidateQueries({ queryKey: queryKeys.settings });
    throw error;
  }
}
