import { type ThemeMode, useTheme } from "../../lib/theme";
import { Select } from "../../ui";

export function AppearanceSection() {
  const { mode, setMode } = useTheme();

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink">Appearance</h2>
      <div className="mt-2 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-ink">Theme</p>
          <p className="text-xs text-ink-secondary">Follow your operating system or lock light/dark mode.</p>
        </div>
        <div className="w-30">
          <Select
            aria-label="Theme"
            value={mode}
            onValueChange={(val) => setMode(val as ThemeMode)}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </div>
      </div>
    </section>
  );
}
