import { LogOut } from "lucide-react";
import { useMe } from "../../api/hooks";
import { useSignOut } from "../../lib/useSignOut";
import { Button } from "../../ui";

export function SessionSection() {
  const { data: me } = useMe();
  const { signOut, pending, confirmation } = useSignOut();
  const username = me?.user?.username ?? "user";

  return (
    <>
      <section className="flex items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-border bg-surface p-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
            Session
          </h2>
          <p
            className="mt-0.5 truncate text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5"
            title={username}
          >
            Signed in as <span className="font-medium text-ink">{username}</span>
          </p>
        </div>
        <Button variant="secondary" onClick={signOut} loading={pending}>
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </Button>
      </section>
      {confirmation}
    </>
  );
}
