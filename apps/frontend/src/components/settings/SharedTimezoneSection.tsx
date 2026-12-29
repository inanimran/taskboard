import { useState } from "react";
import { errorMessage } from "../../api/client";
import { useMe, useSettings, useUpdateSettings } from "../../api/hooks";
import { activeWorkspaces } from "../../lib/places";
import { Spinner } from "../../ui";
import { CARD_CLASS, CARD_SUBTITLE_CLASS, CARD_TITLE_CLASS, FIELD_LABEL } from "./formStyles";
import { TimezoneSelect } from "./TimezoneSelect";

export function SharedTimezoneSection() {
  const { data: me } = useMe();
  const title = activeWorkspaces(me?.workspaces).length > 1 ? "Workspace time zone" : "Shared time zone";
  const { data: settings, isLoading } = useSettings();
  const updateSettings = useUpdateSettings();
  const [error, setError] = useState<string | null>(null);

  const timezone = settings?.shared.timezone ?? "";
  const personalTimezone = settings?.personal.timezone ?? "";

  const choose = async (next: string) => {
    if (!next || next === timezone) return;
    setError(null);
    try {
      await updateSettings.mutateAsync({ shared: { timezone: next } });
    } catch (err) {
      setError(errorMessage(err, "Failed to save settings."));
    }
  };

  return (
    <section className={CARD_CLASS}>
      <h2 className={CARD_TITLE_CLASS}>{title}</h2>
      <p className={CARD_SUBTITLE_CLASS}>
        Controls when reminders fire and repeating tasks roll over in this workspace.
      </p>
      {isLoading || !settings ? (
        <div className="mt-2 flex items-center gap-2 text-sm text-ink-secondary pointer-coarse:mt-3.5">
          <Spinner size="sm" />
          <span>Loading settings…</span>
        </div>
      ) : (
        <div className="mt-4">
          <label htmlFor="general-timezone" className={`${FIELD_LABEL} sr-only`}>
            {title}
          </label>
          <TimezoneSelect
            id="general-timezone"
            value={timezone}
            onChange={(tz) => void choose(tz)}
            disabled={updateSettings.isPending}
          />
          {personalTimezone && personalTimezone !== timezone && (
            <p className="mt-1 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              Your personal time zone is {personalTimezone}.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="mt-2 text-sm text-danger pointer-coarse:text-[length:var(--tb-text-body)]"
            >
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
