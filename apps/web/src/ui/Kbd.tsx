import { cn } from "../lib/cn";
import { formatKeys } from "../lib/platform";

const variantClasses = {
  chip: "h-5 min-w-5 rounded-[var(--radius-sm)] bg-surface-active px-1.5 text-ink-secondary",
  plain: "text-ink-muted",
  inverse: "text-surface/75",
};

export interface KbdProps {
  /** One combo, such as `"mod+k"` or `"shift+enter"`; shown the way the platform writes it. */
  children: string;
  /**
   * `plain` is text only, for hints inside anything with its own edge: buttons, fields, menus, toasts.
   * `inverse` is the same on a tooltip. `chip` is for help text on an open surface.
   */
  variant?: keyof typeof variantClasses;
  className?: string;
}

/** A key hint. The whole combo is one piece, never one box per key. */
export function Kbd({ children, variant = "chip", className }: KbdProps) {
  return (
    <kbd
      className={cn(
        "inline-flex shrink-0 items-center justify-center whitespace-nowrap font-sans text-2xs font-normal",
        variantClasses[variant],
        className,
      )}
    >
      {formatKeys(children)}
    </kbd>
  );
}
