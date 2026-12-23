import { Copy } from "lucide-react";
import { errorMessage } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { Button, useToast } from "../../ui";
import { useTaskDrafts } from "./drafts";

const LABELS: Record<string, string> = {
  title: "Title",
  notes: "Description",
  comment: "New comment",
  subtask: "New subtask",
  "comment-edit": "Edited comment",
  property: "Property",
};

/** The texts typed into a task that can no longer be saved, to copy them somewhere else. */
export function UnsavedTexts({ taskId }: { taskId: string }) {
  const drafts = useTaskDrafts(taskId);
  const { toast } = useToast();
  if (drafts.length === 0) return null;

  const copy = async (text: string) => {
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
    <section aria-label="Unsaved text" className="mt-6 space-y-3">
      <h3 className="text-sm font-semibold text-ink">Your unsaved text</h3>
      {drafts.map(({ field, value }) => (
        <div key={field} className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-ink-secondary">
            <span>{LABELS[field.split(":")[0] ?? ""] ?? "Text"}</span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void copy(value)}
              className="h-6 px-2 text-xs"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </Button>
          </div>
          <p className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--radius-md)] border border-border bg-surface-subtle/30 px-3 py-1.5 text-sm text-ink">
            {value}
          </p>
        </div>
      ))}
    </section>
  );
}
