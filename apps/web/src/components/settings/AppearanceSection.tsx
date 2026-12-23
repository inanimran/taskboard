import { type ThemeMode, useTheme } from "../../lib/theme";
import { Select } from "../../ui";

export function AppearanceSection() {
  const { mode, setMode } = useTheme();

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
        Appearance
      </h2>
      <div className="mt-2 flex items-center justify-between gap-4 pointer-coarse:mt-3.5">
        <div>
          <p className="text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5">
            Theme
          </p>
          <p className="text-xs text-ink-secondary pointer-coarse:mt-1 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
            Follow your operating system or lock light/dark mode.
          </p>
        </div>
        <div className="w-30 pointer-coarse:w-36">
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
