import type { TaskComment } from "@taskboard/client";
import { Copy } from "lucide-react";
import { errorMessage } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { Button, useToast } from "../../ui";
import { orphanCommentEditDrafts } from "./commentEdit";
import { useDraftKey, useTaskDrafts, writeDraftRecord } from "./drafts";
import { useUploadsAt } from "./files/paneFiles";
import { UploadRows } from "./files/UploadRow";

/** Unsaved edits of comments that are gone, and the files chosen for them. `comments` must be every comment the task has. */
export function LostCommentEdits({ taskId, comments }: { taskId: string; comments: readonly TaskComment[] }) {
  const { toast } = useToast();
  const taskKey = useDraftKey(taskId);
  const orphanEdits = orphanCommentEditDrafts(
    useTaskDrafts(taskId),
    comments.map((comment) => comment.id),
  );
  const files = useUploadsAt().filter(
    ({ place }) => place.startsWith("edit:") && !comments.some(({ id }) => place === `edit:${id}`),
  );
  if (orphanEdits.length === 0) return <UploadRows list={files} />;

  const copyTextToClipboard = async (text: string) => {
    try {
      await copyText(text);
      toast({ title: "Copied", variant: "success" });
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(err, err instanceof Error ? err.message : "Copy failed."),
        variant: "danger",
      });
    }
  };

  return (
    <div
      role="status"
      className="space-y-1.5 rounded-[var(--radius-md)] border border-warning/40 bg-warning-soft px-2 py-1.5 text-xs text-ink"
    >
      <span>Your edited comment was deleted elsewhere. Your draft is kept here.</span>
      {orphanEdits.map(({ commentId, value }) => (
        <div key={commentId} className="space-y-1">
          <div className="flex items-center justify-end gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void copyTextToClipboard(value)}
              className="h-6 px-2 text-xs"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => writeDraftRecord(`${taskKey}:comment-edit:${commentId}`, null)}
              className="h-6 px-2 text-xs"
            >
              Discard
            </Button>
          </div>
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--radius-sm)] bg-surface px-2 py-1.5">
            {value}
          </p>
        </div>
      ))}
      <UploadRows list={files} />
    </div>
  );
}
