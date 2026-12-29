import { useNavigate } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../api/client";
import { useLogout, useMe } from "../../api/hooks";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "../../ui";
import { hasFailedAdds } from "../quick-add/failedAdds";
import { hasUnsavedDraftText } from "../task-pane/drafts";

export function SessionSection() {
  const { data: me } = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const username = me?.user?.username ?? "user";

  const signOut = async () => {
    try {
      await logout.mutateAsync();
      void navigate({ to: "/login", replace: true });
    } catch (error) {
      toast({
        title: "Could not sign out",
        description: errorMessage(error),
        variant: "danger",
      });
    }
  };

  const handleLogout = () => {
    if (hasUnsavedDraftText() || hasFailedAdds()) {
      setConfirming(true);
      return;
    }
    void signOut();
  };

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
        <Button variant="secondary" onClick={handleLogout} loading={logout.isPending}>
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </Button>
      </section>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sign out with unsent text?</DialogTitle>
            <DialogDescription>
              Your unsaved text and failed tasks on this device will be cleared.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={logout.isPending}
              onClick={() => {
                setConfirming(false);
                void signOut();
              }}
            >
              Sign out
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
