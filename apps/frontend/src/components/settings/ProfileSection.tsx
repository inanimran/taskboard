import { Check, ChevronDown } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useSettings, useUpdateSettings } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { clockOf, formatClock, safeTimezone, type TimeFormat, timeFormatOf } from "../../lib/date";
import {
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverList,
  PopoverTrigger,
  Spinner,
  useToast,
} from "../../ui";

function getSupportedTimezones(): string[] {
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    if (typeof intl.supportedValuesOf === "function") {
      const list = intl.supportedValuesOf("timeZone");
      if (list.length > 0) return list.includes("UTC") ? list : ["UTC", ...list];
    }
  } catch {
    // Fallback if runtime lacks Intl.supportedValuesOf.
  }
  return [
    "UTC",
    "America/New_York",
    "America/Chicago",
    "America/Los_Angeles",
    "Europe/London",
    "Europe/Berlin",
    "Asia/Tokyo",
  ];
}

function TimezoneSelect({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const timezones = useMemo(getSupportedTimezones, []);
  const selectedRef = useRef<HTMLButtonElement>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return timezones;
    return timezones.filter((tz) => tz.toLowerCase().includes(q));
  }, [search, timezones]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      selectedRef.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          id="settings-timezone"
          type="button"
          aria-label="Time zone"
          className="inline-flex h-7 w-full items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface px-3 text-sm text-ink hover:border-border-strong focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 cursor-pointer pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
        >
          <span className="truncate">{value || "Select time zone…"}</span>
          <ChevronDown
            className="h-3.5 w-3.5 shrink-0 text-ink-muted pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-68 p-2">
        <div className="space-y-2">
          <Input
            aria-label="Search time zones"
            placeholder="Search by city or region"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
          />
          <PopoverList>
            {filtered.length === 0 ? (
              <p className="px-2 py-3 text-center text-xs text-ink-muted">No matching time zone.</p>
            ) : (
              filtered.map((tz) => (
                <button
                  key={tz}
                  ref={tz === value ? selectedRef : undefined}
                  type="button"
                  onClick={() => {
                    onChange(tz);
                    setOpen(false);
                  }}
                  className="flex h-7 w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink hover:bg-surface-hover cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
                >
                  <span className="truncate">{tz}</span>
                  {tz === value && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
                </button>
              ))
            )}
          </PopoverList>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const TIME_FORMAT_OPTIONS: Array<{ value: TimeFormat; label: string }> = [
  { value: "auto", label: "Automatic" },
  { value: "12h", label: "12-hour" },
  { value: "24h", label: "24-hour" },
];

export function ProfileSection() {
  const { data: settings, isLoading } = useSettings();
  const updateSettings = useUpdateSettings();
  const { toast } = useToast();

  const [timezone, setTimezone] = useState("UTC");
  const [timeFormat, setTimeFormat] = useState<TimeFormat>("auto");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!settings) return;
    setTimezone(settings.personal.timezone);
    setTimeFormat(timeFormatOf(settings.personal.timeFormat));
  }, [settings]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const exampleClock = clockOf(now.toISOString(), safeTimezone(timezone.trim()));
  const example = exampleClock ? formatClock(exampleClock, timeFormat) : "";

  const chooseTimeFormat = async (next: TimeFormat) => {
    if (next === timeFormat) return;
    const previous = timeFormat;
    setTimeFormat(next);
    setProfileError(null);
    try {
      await updateSettings.mutateAsync({ personal: { timeFormat: next } });
    } catch (err) {
      setTimeFormat(previous);
      setProfileError(errorMessage(err, "Failed to save settings."));
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    try {
      await updateSettings.mutateAsync({
        personal: { timezone: timezone.trim() },
      });
      toast({ title: "Settings saved", variant: "success" });
    } catch (err) {
      setProfileError(errorMessage(err, "Failed to save settings."));
    }
  };

  const isDirty = settings !== undefined && timezone.trim() !== settings.personal.timezone;

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
        Date and time
      </h2>
      {isLoading ? (
        <div className="mt-2 flex items-center gap-2 text-sm text-ink-secondary pointer-coarse:mt-3.5">
          <Spinner size="sm" />
          <span>Loading settings…</span>
        </div>
      ) : (
        <form onSubmit={handleSaveProfile} className="mt-2 space-y-4 pointer-coarse:mt-3.5">
          <div>
            <label
              htmlFor="settings-timezone"
              className="mb-1 block text-sm font-medium text-ink pointer-coarse:mb-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
            >
              Time zone
            </label>
            <TimezoneSelect value={timezone} onChange={setTimezone} />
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
          {profileError && (
            <p role="alert" className="text-sm text-danger">
              {profileError}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              loading={updateSettings.isPending}
              disabled={!isDirty || updateSettings.isPending}
            >
              Save changes
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
