import { Check, ChevronDown } from "lucide-react";
import { Select as RadixSelect } from "radix-ui";
import { cn } from "../lib/cn";

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}

export function Select({
  value,
  onValueChange,
  options,
  placeholder = "Select…",
  disabled,
  className,
  id,
  "aria-label": ariaLabel,
}: SelectProps) {
  return (
    <RadixSelect.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <RadixSelect.Trigger
        id={id}
        aria-label={ariaLabel}
        className={cn(
          "inline-flex h-7 w-full items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border-strong bg-surface px-3 text-sm text-ink dark:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-body)]",
          "hover:border-border-strong focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30",
          "disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer",
          className,
        )}
      >
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon className="text-ink-muted">
          <ChevronDown
            className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          data-tb-overlay="true"
          position="popper"
          sideOffset={4}
          className="tb-pop-anim tb-select-pop tb-menu-scroll z-50 min-w-[var(--radix-select-trigger-width)] max-h-[206px] overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-surface p-1 text-ink shadow-[var(--tb-shadow-pop)] dark:border-border-strong dark:bg-surface-subtle pointer-coarse:max-h-[min(362px,calc(round(down,var(--radix-select-content-available-height)-10px,44px)+10px))]"
        >
          <RadixSelect.Viewport>
            {options.map((opt) => (
              <RadixSelect.Item
                key={opt.value}
                value={opt.value}
                disabled={opt.disabled}
                className={cn(
                  "relative flex h-7 cursor-pointer select-none items-center rounded-[var(--radius-sm)] pl-7 pr-2 text-sm outline-none pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:pl-9 pointer-coarse:pr-3 pointer-coarse:text-[length:var(--tb-text-body)]",
                  "data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
                )}
              >
                <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center text-accent pointer-coarse:left-2.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]">
                  <RadixSelect.ItemIndicator>
                    <Check
                      className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
                      aria-hidden="true"
                    />
                  </RadixSelect.ItemIndicator>
                </span>
                <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
