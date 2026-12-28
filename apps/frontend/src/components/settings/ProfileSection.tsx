import { useEffect, useState } from "react";
import { errorMessage } from "../../api/client";
import { useSettings, useUpdateSettings } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { clockOf, formatClock, safeTimezone, type TimeFormat, timeFormatOf } from "../../lib/date";
import { browserTimezoneOffer } from "../../lib/preferencesLogic";
import { Button, Spinner } from "../../ui";
import { CARD_CLASS, CARD_SUBTITLE_CLASS, CARD_TITLE_CLASS, FIELD_LABEL } from "./formStyles";
import { TimezoneSelect } from "./TimezoneSelect";

const TIME_FORMAT_OPTIONS: Array<{ value: TimeFormat; label: string }> = [
  { value: "auto", label: "Automatic" },
  { value: "12h", label: "12-hour" },
  { value: "24h", label: "24-hour" },
];

export function ProfileSection() {
  const { data: settings, isLoading } = useSettings();
  const updateSettings = useUpdateSettings();

  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [browserZone, setBrowserZone] = useState<string | undefined>(undefined);

  useEffect(() => {
    try {
      setBrowserZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch {
      setBrowserZone(undefined);
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const timezone = settings?.personal.timezone ?? "";
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const exampleClock = clockOf(now.toISOString(), safeTimezone(timezone));
  const example = exampleClock ? formatClock(exampleClock, timeFormat) : "";
  const offer = settings ? browserTimezoneOffer(timezone, browserZone) : null;

  const chooseTimezone = async (next: string) => {
    if (!next || next === timezone) return;
    setError(null);
    try {
      await updateSettings.mutateAsync({ personal: { timezone: next } });
    } catch (err) {
      setError(errorMessage(err, "Failed to save settings."));
    }
  };

  const chooseTimeFormat = async (next: TimeFormat) => {
    if (next === timeFormat) return;
    setError(null);
    try {
      await updateSettings.mutateAsync({ personal: { timeFormat: next } });
    } catch (err) {
      setError(errorMessage(err, "Failed to save settings."));
    }
  };

  return (
    <section className={CARD_CLASS}>
      <h2 className={CARD_TITLE_CLASS}>Date and time</h2>
      <p className={CARD_SUBTITLE_CLASS}>Used for your Home agenda, Calendar, and timestamps.</p>
      {isLoading || !settings ? (
        <div className="mt-2 flex items-center gap-2 text-sm text-ink-secondary pointer-coarse:mt-3.5">
          <Spinner size="sm" />
          <span>Loading settings…</span>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div>
            <label htmlFor="preferences-timezone" className={FIELD_LABEL}>
              Your time zone
            </label>
            <TimezoneSelect
              id="preferences-timezone"
              value={timezone}
              onChange={(tz) => void chooseTimezone(tz)}
              disabled={updateSettings.isPending}
            />
            {offer && (
              <Button
                size="sm"
                variant="ghost"
                className="mt-1 px-0 text-accent hover:bg-transparent hover:text-accent-hover hover:underline"
                disabled={updateSettings.isPending}
                onClick={() => void chooseTimezone(offer)}
              >
                Use {offer}
              </Button>
            )}
          </div>
          <div>
            <div className="mb-1 flex items-baseline justify-between gap-2 pointer-coarse:mb-1.5">
              <span
                id="settings-time-format-label"
                className="block text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
              >
                Time format
              </span>
              <span
                className="text-xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]"
                aria-live="polite"
              >
                Example: {example}
              </span>
            </div>
            <fieldset
              aria-labelledby="settings-time-format-label"
              className="m-0 inline-flex h-7 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface p-px pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:border-0 pointer-coarse:p-0 pointer-coarse:ring-1 pointer-coarse:ring-inset pointer-coarse:ring-border-strong/80"
            >
              <legend className="sr-only">Time format</legend>
              {TIME_FORMAT_OPTIONS.map((option) => {
                const active = timeFormat === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    disabled={updateSettings.isPending}
                    onClick={() => void chooseTimeFormat(option.value)}
                    className={cn(
                      "h-6 cursor-pointer rounded-[var(--radius-sm)] px-2 text-xs transition-colors duration-100 disabled:opacity-50 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:rounded-[var(--radius-md)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-secondary)]",
                      active ? "bg-surface-active font-medium text-ink" : "text-ink-secondary hover:text-ink",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </fieldset>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger pointer-coarse:text-[length:var(--tb-text-body)]">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
