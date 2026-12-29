import type { Settings } from "@taskboard/client";
import type { ShownSettingsPatch } from "./hooks/settings";

/** The settings shown while a change is on its way, leaving the previous value untouched. */
export function applySettingsPatch(settings: Settings, patch: ShownSettingsPatch): Settings {
  const next: Settings = {
    personal: { ...settings.personal },
    shared: { ...settings.shared },
  };
  if (patch.personal) {
    const { timezone, timeFormat, defaultBoardId } = patch.personal;
    if (timezone !== undefined) next.personal.timezone = timezone;
    if (timeFormat !== undefined) next.personal.timeFormat = timeFormat;
    if (defaultBoardId !== undefined) next.personal.defaultBoardId = defaultBoardId;
  }
  if (patch.shared) {
    const { timezone, defaultStages } = patch.shared;
    if (timezone !== undefined) next.shared.timezone = timezone;
    if (defaultStages !== undefined) {
      next.shared.defaultStages = defaultStages.map((stage) => ({ ...stage }));
    }
  }
  return next;
}

/** The value to put back when a failed optimistic change goes back. */
export function restoredSettings(previous: Settings | undefined): Settings | undefined {
  return previous;
}

export type SettingsInvalidation = {
  taskViews: boolean;
  boards: boolean;
  boardDetails: boolean;
};

/** Which caches a settings change can affect; a personal format change only updates settings. */
export function settingsInvalidation(patch: ShownSettingsPatch): SettingsInvalidation {
  const timezoneChanged = patch.personal?.timezone !== undefined || patch.shared?.timezone !== undefined;
  const defaultBoardChanged = patch.personal?.defaultBoardId !== undefined;
  return {
    taskViews: timezoneChanged,
    boards: defaultBoardChanged,
    boardDetails: defaultBoardChanged,
  };
}
