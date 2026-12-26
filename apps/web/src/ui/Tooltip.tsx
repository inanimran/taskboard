import { Tooltip as RadixTooltip } from "radix-ui";
import type { ReactNode } from "react";
import { Kbd } from "./Kbd";

export function TooltipProvider({ children }: { children: ReactNode }) {
  return <RadixTooltip.Provider delayDuration={350}>{children}</RadixTooltip.Provider>;
}

export interface TooltipProps {
  /** Without content there is no tooltip. */
  content: ReactNode;
  shortcut?: string;
  side?: "top" | "right" | "bottom" | "left";
  children: ReactNode;
}

export function Tooltip({ content, shortcut, side = "top", children }: TooltipProps) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      {content && (
        <RadixTooltip.Portal>
          <RadixTooltip.Content
            side={side}
            sideOffset={6}
            className="tb-pop-anim tb-tooltip-pop z-50 inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-ink px-2 py-1 text-xs font-medium text-surface shadow-[var(--tb-shadow-pop)] dark:border-border-strong"
          >
            <span>{content}</span>
            {shortcut && <Kbd variant="inverse">{shortcut}</Kbd>}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      )}
    </RadixTooltip.Root>
  );
}
