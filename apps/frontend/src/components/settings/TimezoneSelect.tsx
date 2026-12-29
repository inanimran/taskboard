import { Check, ChevronDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Input, Popover, PopoverContent, PopoverList, PopoverTrigger } from "../../ui";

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

export function TimezoneSelect({
  value,
  onChange,
  id,
  disabled = false,
}: {
  value: string;
  onChange: (tz: string) => void;
  id?: string;
  disabled?: boolean;
}) {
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
          id={id}
          type="button"
          disabled={disabled}
          className="inline-flex h-7 w-full items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border-strong bg-surface px-3 text-sm text-ink dark:bg-surface-hover hover:border-border-strong focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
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
