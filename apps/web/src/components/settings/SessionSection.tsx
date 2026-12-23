import { useNavigate } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { useLogout, useMe } from "../../api/hooks";
import { Button } from "../../ui";

export function SessionSection() {
  const { data: me } = useMe();
  const logout = useLogout();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout.mutateAsync();
    void navigate({ to: "/login", replace: true });
  };

  return (
    <section className="flex items-center justify-between rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <div>
        <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
          Session
        </h2>
        <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          Signed in as <span className="font-medium text-ink">{me?.user?.username ?? "user"}</span>
        </p>
      </div>
      <Button variant="secondary" onClick={handleLogout} loading={logout.isPending}>
        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Sign out</span>
      </Button>
    </section>
  );
}
