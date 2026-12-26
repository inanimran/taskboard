import { Check, ChevronRight } from "lucide-react";
import { DropdownMenu as RadixDropdown } from "radix-ui";
import { type ComponentPropsWithoutRef, useEffect, useRef } from "react";
import { cn } from "../lib/cn";

export const DropdownMenu = RadixDropdown.Root;
export const DropdownMenuTrigger = RadixDropdown.Trigger;

export function DropdownMenuContent({
  className,
  align = "end",
  sideOffset = 4,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.Content>) {
  return (
    <RadixDropdown.Portal>
      <RadixDropdown.Content
        data-tb-overlay="true"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "tb-pop-anim tb-menu-scroll z-50 max-h-[min(346px,calc(round(down,var(--radix-dropdown-menu-content-available-height)-10px,28px)+10px))] overflow-y-auto min-w-37 rounded-[var(--radius-lg)] border border-border bg-surface p-1 text-sm text-ink shadow-[var(--tb-shadow-pop)] outline-none dark:border-border-strong dark:bg-surface-subtle pointer-coarse:max-h-[min(450px,calc(round(down,var(--radix-dropdown-menu-content-available-height)-10px,44px)+10px))] pointer-coarse:min-w-48 pointer-coarse:text-[length:var(--tb-text-body)]",
          className,
        )}
        {...props}
      />
    </RadixDropdown.Portal>
  );
}

export function DropdownMenuItem({
  className,
  danger = false,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.Item> & { danger?: boolean }) {
  return (
    <RadixDropdown.Item
      className={cn(
        "flex h-7 cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] px-2 text-sm outline-none pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]",
        "data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        danger ? "text-danger" : "text-ink",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuLabel({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.Label>) {
  return (
    <RadixDropdown.Label
      className={cn(
        "px-2 py-1 text-2xs font-medium uppercase tracking-wider text-ink-muted pointer-coarse:px-3 pointer-coarse:py-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)]",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.Separator>) {
  return <RadixDropdown.Separator className={cn("my-1 h-px bg-border", className)} {...props} />;
}

export const DropdownMenuSub = RadixDropdown.Sub;

export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.SubTrigger>) {
  return (
    <RadixDropdown.SubTrigger
      className={cn(
        "flex h-7 cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] px-2 text-sm text-ink outline-none pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]",
        "data-[highlighted]:bg-surface-hover data-[state=open]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRight
        className="ml-auto h-3.5 w-3.5 text-ink-muted pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
        aria-hidden="true"
      />
    </RadixDropdown.SubTrigger>
  );
}

export function DropdownMenuSubContent({
  className,
  sideOffset = 4,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.SubContent>) {
  return (
    <RadixDropdown.Portal>
      <RadixDropdown.SubContent
        data-tb-overlay="true"
        sideOffset={sideOffset}
        className={cn(
          "tb-pop-anim tb-menu-scroll z-50 max-h-[min(346px,calc(round(down,var(--radix-dropdown-menu-content-available-height)-10px,28px)+10px))] min-w-34 overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-surface p-1 text-sm text-ink shadow-[var(--tb-shadow-pop)] outline-none dark:border-border-strong dark:bg-surface-subtle pointer-coarse:max-h-[min(450px,calc(round(down,var(--radix-dropdown-menu-content-available-height)-10px,44px)+10px))] pointer-coarse:min-w-44 pointer-coarse:text-[length:var(--tb-text-body)]",
          className,
        )}
        {...props}
      />
    </RadixDropdown.Portal>
  );
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDropdown.CheckboxItem>) {
  return (
    <RadixDropdown.CheckboxItem
      className={cn(
        "relative flex h-7 cursor-pointer select-none items-center gap-2 rounded-[var(--radius-sm)] pl-7 pr-2 text-sm text-ink outline-none pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:pl-9 pointer-coarse:pr-3 pointer-coarse:text-[length:var(--tb-text-body)]",
        "data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center text-accent pointer-coarse:left-2.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]">
        <RadixDropdown.ItemIndicator>
          <Check
            className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
        </RadixDropdown.ItemIndicator>
      </span>
      {children}
    </RadixDropdown.CheckboxItem>
  );
}

/**
 * Goes first in a menu that a key can open without its button. The menu puts the focus on its first item only
 * when it saw the key itself; one opened with the pointer is left alone.
 */
export function FocusFirstItem() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const menu = ref.current?.closest("[role=menu]");
      if (menu !== document.activeElement || !menu?.matches(":focus-visible")) return;
      menu.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    });
    return () => window.clearTimeout(timer);
  }, []);
  return <span ref={ref} hidden />;
}
