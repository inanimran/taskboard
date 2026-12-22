import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { invalidateBoardViews } from "../../api/board-hooks";
import { isApiError } from "../../api/client";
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
      undo,
      onUndone,
    }: {
      title: string;
      description?: string;
      undo: () => Promise<UndoResult>;
      onUndone?: () => void;
    }) => {
      toast({
        title,
        description,
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () => {
            undo()
              .then((result) => {
                if (result && result.status === "partially_undone") {
                  toast({
                    title: "Partly undone",
                    description: `${result.skipped?.length ?? 0} changes were edited again since and were kept.`,
                  });
                }
                onUndone?.();
              })
              .catch((error: unknown) => {
                toast({
                  title: "Could not undo",
                  description: isApiError(error) ? error.message : undefined,
                  variant: "danger",
                });
              })
              .finally(() => {
                invalidateBoardViews(qc);
                void qc.invalidateQueries({ queryKey: queryKeys.trash() });
              });
          },
        },
      });
    },
    [qc, toast],
  );
}
