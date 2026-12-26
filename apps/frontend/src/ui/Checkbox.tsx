import { Check } from "lucide-react";
import { Checkbox as RadixCheckbox } from "radix-ui";
import { useId } from "react";
import { cn } from "../lib/cn";

export interface CheckboxProps {
  checked: boolean | "indeterminate";
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  disabled,
  className,
  id,
  "aria-label": ariaLabel,
}: CheckboxProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;

  const box = (
    <RadixCheckbox.Root
      id={controlId}
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      onCheckedChange={(val) => onCheckedChange(val === true)}
      className={cn(
        "tb-hit-40 flex h-4 w-4 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border transition-[transform,background-color,border-color] duration-100 cursor-pointer pointer-coarse:h-5 pointer-coarse:w-5",
        "border-border-strong bg-surface hover:border-ink-muted active:scale-95",
        "data-[state=checked]:border-accent-solid data-[state=checked]:bg-accent-solid data-[state=checked]:text-accent-ink",
        "disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      <RadixCheckbox.Indicator>
        <Check
          className="tb-check-pop h-3 w-3 stroke-[2.5] pointer-coarse:h-3.5 pointer-coarse:w-3.5"
          aria-hidden="true"
        />
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  );

  if (!label) return box;

  return (
    <label
      htmlFor={controlId}
      className={cn(
        "inline-flex items-center gap-2 text-sm text-ink select-none cursor-pointer pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:gap-2.5 pointer-coarse:text-[length:var(--tb-text-body)]",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      {box}
      <span>{label}</span>
    </label>
  );
}
