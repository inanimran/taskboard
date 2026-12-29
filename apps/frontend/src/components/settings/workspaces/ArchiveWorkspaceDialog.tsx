import type { Workspace } from "@taskboard/client";
import { useArchiveWorkspace } from "../../../api/hooks";
import { unsavedTexts } from "../../../lib/unsavedTexts";
import { useScope } from "../../../lib/workspace";
import { ConfirmDialog } from "../ConfirmDialog";

/** For the workspace on screen. Afterwards `WorkspaceRoute` sees that it is gone, says so and leaves. */
export function ArchiveWorkspaceDialog({
  open,
  workspace,
  onClose,
}: {
  open: boolean;
  workspace: Pick<Workspace, "id" | "name">;
  onClose: () => void;
}) {
  const archive = useArchiveWorkspace();
  const scope = useScope();
  const hasTexts = open && unsavedTexts(scope.key).length > 0;
  return (
    <ConfirmDialog
      open={open}
      title={`Archive ${workspace.name}?`}
      description={
        <>
          {workspace.name} will be hidden from all members right away and its agent keys will stop working.
          Boards, tasks, comments, and history stay safe. Only you can bring it back.
          {hasTexts &&
            " You have unsaved drafts in this workspace. Save or finish them first if you need them."}
        </>
      }
      confirmLabel="Archive workspace"
      danger
      failure="Could not archive the workspace."
      onClose={onClose}
      onConfirm={async () => {
        scope.leaving = "archived";
        try {
          await archive.mutateAsync(workspace.id);
          onClose();
        } catch (error) {
          scope.leaving = null;
          throw error;
        }
      }}
    />
  );
}
