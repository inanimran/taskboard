import { type ThemeMode, useTheme } from "../../lib/theme";
import { Select } from "../../ui";

export function AppearanceSection() {
  const { mode, setMode } = useTheme();

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <div className="flex flex-col gap-2 pointer-coarse:gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
            Appearance
          </h2>
          <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
            Follow your operating system or lock light/dark mode.
          </p>
        </div>
        <div className="w-full sm:w-30 pointer-coarse:w-full">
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
