import { Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { APP_NAME } from "../lib/appName";
import { useTheme } from "../lib/theme";
import { Button } from "../ui";
import { DayRing } from "./DayRing";

const THEME_LABELS = {
  system: "System",
  light: "Light",
  dark: "Dark",
} as const;

/** The shared frame for the sign-in and first-account pages. */
export function AuthFrame({ children }: { children: ReactNode }) {
  const { mode, cycleMode } = useTheme();

  return (
    <div className="flex min-h-dvh flex-col bg-bg text-ink">
      <div className="flex justify-end p-4 pointer-coarse:pt-[max(16px,env(safe-area-inset-top))] pointer-coarse:pr-[max(16px,env(safe-area-inset-right))]">
        <Button size="sm" variant="ghost" onClick={cycleMode} aria-label={`Theme: ${THEME_LABELS[mode]}`}>
          {mode === "dark" ? (
            <Moon className="h-3.5 w-3.5" aria-hidden="true" />
          ) : mode === "light" ? (
            <Sun className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{THEME_LABELS[mode]}</span>
        </Button>
      </div>

      <main className="flex flex-1 items-center justify-center px-4 pb-12 pointer-coarse:pb-[max(48px,env(safe-area-inset-bottom))]">
        <div className="w-full max-w-72 pointer-coarse:max-w-80">
          <div className="mb-6 flex items-center gap-3">
            <DayRing size={32} />
            <h1 className="min-w-0 break-words text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)]">
              {APP_NAME}
            </h1>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
