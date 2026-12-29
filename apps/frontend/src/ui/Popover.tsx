import { Popover as RadixPopover } from "radix-ui";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../lib/cn";

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverAnchor = RadixPopover.Anchor;

/** Has no padding of its own: classes are joined, not merged, so a default could not be overridden. */
export function PopoverContent({
  className,
  align = "start",
  sideOffset = 6,
  collisionPadding = 8,
  ...props
}: ComponentPropsWithoutRef<typeof RadixPopover.Content>) {
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        data-tb-overlay="true"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "tb-pop-anim z-50 rounded-[var(--radius-lg)] border border-border bg-surface text-sm text-ink shadow-[var(--tb-shadow-pop)] outline-none dark:border-border-strong dark:bg-surface-subtle",
          className,
        )}
        {...props}
      />
    </RadixPopover.Portal>
  );
}

/**
 * The scrolling list of a popover with 8px padding. It opens on whole 28px rows, eight at most, and
 * fewer when the window is short. As the last thing in the popover it reaches its bottom edge, and it
 * always reaches the right edge, so the scrollbar sits there and rows keep their width with it.
 */
export function PopoverList({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return (
    <div
      className={cn(
        "tb-menu-scroll -mr-2 max-h-[min(246px,calc(round(down,var(--radix-popover-content-available-height,100dvh)-54px,30px)+6px))] space-y-0.5 overflow-y-auto [scrollbar-gutter:stable] last:-mb-2 last:pb-2 pointer-coarse:max-h-[min(374px,calc(round(down,var(--radix-popover-content-available-height,100dvh)-68px,46px)+6px))]",
        className,
      )}
      {...props}
    />
  );
}
