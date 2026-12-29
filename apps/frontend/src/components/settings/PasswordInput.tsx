import { Eye, EyeOff } from "lucide-react";
import { forwardRef, useState } from "react";
import { Input, type InputProps } from "../../ui";

/** A password field with a show/hide eye toggle, masked by default. */
export const PasswordInput = forwardRef<HTMLInputElement, InputProps>(function PasswordInput(
  { className, ...props },
  ref,
) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative flex items-center">
      <Input
        ref={ref}
        {...props}
        type={shown ? "text" : "password"}
        className={`pr-8! pointer-coarse:pr-12!${className ? ` ${className}` : ""}`}
      />
      <button
        type="button"
        aria-label={shown ? "Hide password" : "Show password"}
        aria-pressed={shown}
        disabled={props.disabled}
        onClick={() => setShown((value) => !value)}
        className="absolute right-0.5 inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-50 cursor-pointer pointer-coarse:right-0 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
      >
        {shown ? (
          <EyeOff
            className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
        ) : (
          <Eye
            className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
        )}
      </button>
    </div>
  );
});
