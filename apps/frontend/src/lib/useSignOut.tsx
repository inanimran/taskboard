import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { errorMessage } from "../api/client";
import { useLogout } from "../api/hooks";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useAccountToast,
} from "../ui";
import { hasUnsavedText } from "./unsavedTexts";

/** Signs out, after asking when that would clear text somewhere, in any workspace. */
export function useSignOut(): { signOut: () => void; pending: boolean; confirmation: ReactNode } {
  const logout = useLogout();
  const navigate = useNavigate();
  const { toast } = useAccountToast();
  const [confirming, setConfirming] = useState(false);

  const run = async () => {
    try {
      await logout.mutateAsync();
      void navigate({ to: "/login", search: {}, replace: true });
    } catch (error) {
      toast({ title: "Could not sign out", description: errorMessage(error), variant: "danger" });
    }
  };

  return {
    signOut: () => {
      if (hasUnsavedText()) setConfirming(true);
      else void run();
    },
    pending: logout.isPending,
    confirmation: (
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
                void run();
              }}
            >
              Sign out
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    ),
  };
}
