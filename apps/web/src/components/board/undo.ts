import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { invalidateBoardViews } from "../../api/board-hooks";
import { errorMessage, isApiError } from "../../api/client";
import { queryKeys } from "../../api/keys";
import { useToast } from "../../ui";

type UndoResult = { status?: string; skipped?: string[] } | undefined;

/**
 * Shows a toast with an Undo action. The undo runs outside any component's mutation so it still works
 * after the component that started the change has unmounted (a closed dialog, a deleted column).
 */
export function useUndoToast() {
  const qc = useQueryClient();
  const { toast } = useToast();

  return useCallback(
    ({
      title,
      description,
      undoMessage,
      undo,
      onUndone,
    }: {
      title: string;
      description?: string;
      undoMessage?: string;
      undo: () => Promise<UndoResult>;
      onUndone?: () => void;
    }) => {
      toast({
        title,
        description,
        ...(undoMessage ? { undoMessage } : {}),
        duration: 8000,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              const result = await undo();
              if (result?.status === "already_undone") return false;
              if (result && result.status === "partially_undone") {
                toast({
                  title: "Partly undone",
                  description: `${result.skipped?.length ?? 0} changes were edited again since and were kept.`,
                });
                onUndone?.();
                return false;
              }
              onUndone?.();
              return true;
            } catch (error) {
              if (isApiError(error) && error.status === 404) return false;
              if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
              toast({
                title: "Could not undo",
                description: errorMessage(error),
                variant: "danger",
              });
              return false;
            } finally {
              invalidateBoardViews(qc);
              void qc.invalidateQueries({ queryKey: queryKeys.trash() });
            }
          },
        },
      });
    },
    [qc, toast],
  );
}
