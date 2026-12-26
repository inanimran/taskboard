import { type FormEvent, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import { useChangePassword } from "../../api/hooks";
import { Button, Input, useToast } from "../../ui";

type PasswordError = {
  message: string;
  field?: "current" | "next" | "confirm";
};

export function PasswordSection() {
  const changePassword = useChangePassword();
  const { toast } = useToast();

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<PasswordError | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!current) {
      setError({ message: "Enter your current password.", field: "current" });
      return;
    }
    if (next.length < 8) {
      setError({ message: "New password must be at least 8 characters.", field: "next" });
      return;
    }
    if (next !== confirm) {
      setError({ message: "New passwords do not match.", field: "confirm" });
      return;
    }

    try {
      await changePassword.mutateAsync({ current, next });
      setCurrent("");
      setNext("");
      setConfirm("");
      toast({ title: "Password changed", variant: "success" });
    } catch (err) {
      if (isApiError(err) && err.code === "invalid_credentials") {
        setError({ message: "Current password is incorrect.", field: "current" });
      } else {
        setError({
          message: errorMessage(err, "Could not change password. Try again."),
        });
      }
    }
  };

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
        Password
      </h2>
      <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
        Changing your password signs out all other sessions and keeps this browser signed in. API tokens stay
        valid.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
        <div>
          <label
            htmlFor="settings-current-password"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:mb-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
          >
            Current password
          </label>
          <Input
            id="settings-current-password"
            name="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            invalid={error?.field === "current"}
            disabled={changePassword.isPending}
          />
        </div>

        <div>
          <label
            htmlFor="settings-new-password"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:mb-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
          >
            New password
          </label>
          <Input
            id="settings-new-password"
            name="new-password"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            invalid={error?.field === "next"}
            disabled={changePassword.isPending}
          />
        </div>

        <div>
          <label
            htmlFor="settings-confirm-password"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:mb-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
          >
            Confirm new password
          </label>
          <Input
            id="settings-confirm-password"
            name="confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            invalid={error?.field === "confirm"}
            disabled={changePassword.isPending}
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        )}

        <div className="flex justify-end">
          <Button type="submit" variant="secondary" loading={changePassword.isPending}>
            Change password
          </Button>
        </div>
      </form>
    </section>
  );
}
