import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { errorMessage, onAccountChange, onSignOut } from "../api/client";
import { apiOf } from "../api/scope";
import { useToast } from "../ui";
import { CopyBlockedError, copyText } from "./clipboard";

const SAVE_WAIT_MS = 3000;
const WARM_MS = 30_000;

/** Resolves once edits that are being saved have reached the server, or after a few seconds. */
function whenSaved(qc: QueryClient): Promise<void> {
  if (qc.isMutating() === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, SAVE_WAIT_MS);
    const unsubscribe = qc.getMutationCache().subscribe(() => {
      if (qc.isMutating() === 0) finish();
    });
  });
}

const fetchPrompt = async (qc: QueryClient, idOrKey: string) => {
  await whenSaved(qc);
  return (await apiOf(qc).tasks.agentPrompt(idOrKey)).prompt;
};

let warm: { qc: QueryClient; idOrKey: string; at: number; text: string | null } | null = null;
const clearWarmPrompt = () => {
  warm = null;
};
onAccountChange(clearWarmPrompt);
onSignOut(clearWarmPrompt);

/** Loads the prompt when a menu that offers it opens, so choosing it can copy within the click itself. */
export function warmAgentPrompt(qc: QueryClient, idOrKey: string): void {
  const mine = { qc, idOrKey, at: Date.now(), text: null as string | null };
  warm = mine;
  void fetchPrompt(qc, idOrKey).then(
    (text) => {
      mine.text = text;
    },
    // Choosing the item asks again, and reports what is wrong.
    () => undefined,
  );
}

/**
 * Copies a task as a prompt for an agent. `warmed` uses the text loaded by the menu this was chosen in;
 * anything else asks the server, because the task may have changed since.
 */
export function useCopyForAgent() {
  const qc = useQueryClient();
  const { toast } = useToast();

  return useCallback(
    (idOrKey: string, { warmed = false }: { warmed?: boolean } = {}) => {
      const isWarm = warm?.qc === qc && warm.idOrKey === idOrKey;
      const ready = warmed && warm && isWarm && Date.now() - warm.at < WARM_MS ? warm.text : null;
      const showCopied = () => toast({ title: "Copied", variant: "success" });
      const showFailed = (error: unknown) =>
        toast({
          title: "Could not copy the task",
          description: errorMessage(error),
          variant: "danger",
        });

      copyText(ready ?? fetchPrompt(qc, idOrKey)).then(showCopied, (error) => {
        if (!(error instanceof CopyBlockedError)) return showFailed(error);
        const { text } = error;
        toast({
          title: "Ready to copy",
          description: "The browser needs one more click.",
          action: { label: "Copy", onClick: () => void copyText(text).then(showCopied, showFailed) },
        });
      });
    },
    [qc, toast],
  );
}
