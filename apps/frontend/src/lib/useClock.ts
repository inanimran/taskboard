import { useOwnSettings, useSettings } from "../api/hooks";
import { safeTimezone, type TimeFormat, timeFormatOf } from "./date";
import { useOptionalWorkspace } from "./workspace";

/** One's own time zone and time format, on pages that also exist outside every workspace. */
export function useClock(): { tz: string; timeFormat: TimeFormat } {
  const inside = useOptionalWorkspace() !== null;
  const { data: settings } = useSettings({ enabled: inside });
  const { data: own } = useOwnSettings(!inside);
  const personal = inside ? settings?.personal : own;
  return { tz: safeTimezone(personal?.timezone), timeFormat: timeFormatOf(personal?.timeFormat) };
}
