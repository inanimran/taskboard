import { useNavigate } from "@tanstack/react-router";
import type { Workspace } from "@taskboard/client";
import { useCallback, useState } from "react";
import { errorMessage } from "../../../api/client";
import { useBringBackWorkspace } from "../../../api/hooks";
import { useAccountToast } from "../../../ui";

/** Brings an archived workspace back at once; there is nothing to confirm. */
export function useBringBack() {
  const { mutateAsync } = useBringBackWorkspace();
  const navigate = useNavigate();
  const { toast } = useAccountToast();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const bringBack = useCallback(
    async ({ id, name }: Pick<Workspace, "id" | "name">, { quiet = false } = {}): Promise<boolean> => {
      setPendingId(id);
      try {
        const { slug } = await mutateAsync(id);
        toast({
          title: `Brought back ${name}`,
          // Not where the page itself turns into the workspace.
          ...(quiet
            ? {}
            : {
                action: {
                  label: "Open",
                  onClick: () => void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: slug } }),
                },
              }),
        });
        return true;
      } catch (error) {
        toast({
          title: `Could not bring back ${name}`,
          description: errorMessage(error, "Try again."),
          variant: "danger",
        });
        return false;
      } finally {
        setPendingId(null);
      }
    },
    [mutateAsync, navigate, toast],
  );

  return { bringBack, pendingId };
}
