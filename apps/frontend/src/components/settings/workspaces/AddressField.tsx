import { validateSlug } from "@taskboard/core/browser";
import { forwardRef } from "react";
import { isApiError } from "../../../api/client";
import { cn } from "../../../lib/cn";
import { FIELD_ERROR, FIELD_HINT, FIELD_LABEL } from "../formStyles";

/** What is wrong with an address, in the words of the server's own rules, or null. */
export function addressProblem(slug: string): string | null {
  try {
    validateSlug(slug);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Choose another address";
    // The rules use straight quotes, the app's own texts typographic ones.
    return `${message.replace(/'/g, "’").replace(/"([^"]*)"/, "“$1”")}.`;
  }
}

/** What to say under the field when the server refused an address, or null when it was about something else. */
export function refusedAddress(error: unknown): string | null {
  if (!isApiError(error)) return null;
  if (error.status === 409 && /address/i.test(error.message)) return "That address is already in use.";
  if (error.code === "invalid" && /address|letters a to z/i.test(error.message)) return `${error.message}.`;
  return null;
}

export const AddressField = forwardRef<
  HTMLInputElement,
  {
    id: string;
    value: string;
    onChange: (value: string) => void;
    onBlur?: () => void;
    error: string | null;
    disabled?: boolean;
    autoFocus?: boolean;
  }
>(function AddressField({ id, value, onChange, onBlur, error, disabled = false, autoFocus = false }, ref) {
  const isValid = Boolean(value) && addressProblem(value) === null;
  return (
    <div>
      <label htmlFor={id} className={FIELD_LABEL}>
        Address
      </label>
      <div
        className={cn(
          "flex h-7 items-center rounded-[var(--radius-md)] border bg-surface px-2 text-sm transition-colors focus-within:ring-2 dark:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]",
          error
            ? "border-danger focus-within:ring-danger/30"
            : "border-border-strong focus-within:border-accent focus-within:ring-accent/30",
          disabled && "cursor-not-allowed bg-surface-subtle opacity-50",
        )}
      >
        <span aria-hidden="true" className="font-mono text-ink-muted">
          /
        </span>
        <input
          ref={ref}
          id={id}
          name="address"
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          // biome-ignore lint/a11y/noAutofocus: the only field of its dialog
          autoFocus={autoFocus}
          maxLength={50}
          value={value}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
          onBlur={onBlur}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint`}
          disabled={disabled}
          className="h-full min-w-0 flex-1 bg-transparent font-mono text-ink outline-none"
        />
      </div>
      {error ? (
        <p id={`${id}-hint`} role="alert" className={FIELD_ERROR}>
          {error}
        </p>
      ) : (
        <p id={`${id}-hint`} className={cn(FIELD_HINT, "truncate")}>
          {isValid ? `${window.location.host}/${value}` : "Letters a to z, numbers, and dashes."}
        </p>
      )}
    </div>
  );
});
