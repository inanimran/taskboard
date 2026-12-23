import { type FormEvent, useEffect, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import { useChangeUsername, useMe } from "../../api/hooks";
import { Button, Input, useToast } from "../../ui";

type UsernameError = {
  message: string;
  field?: "username" | "current";
};

export function UsernameSection() {
  const { data: me } = useMe();
  const changeUsername = useChangeUsername();
  const { toast } = useToast();

  const [username, setUsername] = useState("");
  const [current, setCurrent] = useState("");
  const [error, setError] = useState<UsernameError | null>(null);

  useEffect(() => {
    if (me?.user?.username) setUsername(me.user.username);
  }, [me?.user?.username]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!username.trim()) {
      setError({ message: "Enter a username.", field: "username" });
      return;
    }
    if (!current) {
      setError({ message: "Enter your current password.", field: "current" });
      return;
    }

    try {
      await changeUsername.mutateAsync({ current, username: username.trim() });
      setCurrent("");
      toast({ title: "Username changed", variant: "success" });
    } catch (err) {
      if (isApiError(err) && (err.code === "invalid_credentials" || err.message.includes("password"))) {
        setError({ message: "Current password is incorrect.", field: "current" });
      } else if (isApiError(err) && err.code === "invalid") {
        setError({
          message: "Choose another username, with no spaces and at most 50 characters.",
          field: "username",
        });
      } else {
        setError({
          message: errorMessage(err, "Could not change username. Try again."),
        });
      }
    }
  };

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
        Username
      </h2>
      <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
        You sign in with this name.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
        <div>
          <label
            htmlFor="settings-username"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:mb-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
          >
            Username
          </label>
          <Input
            id="settings-username"
            name="username"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            invalid={error?.field === "username"}
            disabled={changeUsername.isPending}
          />
        </div>

        <div>
          <label
            htmlFor="settings-username-password"
            className="mb-1 block text-sm font-medium text-ink pointer-coarse:mb-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5"
          >
            Current password
          </label>
          <Input
            id="settings-username-password"
            name="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            invalid={error?.field === "current"}
            disabled={changeUsername.isPending}
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        )}

        <div className="flex justify-end">
          <Button type="submit" variant="secondary" loading={changeUsername.isPending}>
            Change username
          </Button>
        </div>
      </form>
    </section>
  );
}
