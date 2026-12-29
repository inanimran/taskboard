import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../api/client";
import { copyText } from "../lib/clipboard";
import type { UnsavedText } from "../lib/unsavedTexts";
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

const COPIED_MS = 1600;

/** Shown when somebody lost a workspace while text of theirs was unsaved there. */
export function AccessLostDialog({
  name,
  reason,
  texts,
  leaveLabel,
  onLeave,
}: {
  name: string;
  reason: "removed" | "archived";
  texts: readonly UnsavedText[];
  leaveLabel: string;
  onLeave: () => void;
}) {
  return (
    <UnsavedTextsDialog
      title={reason === "archived" ? `${name} was archived` : `You no longer have access to ${name}`}
      description="Changes can’t be saved there anymore, but your unsaved text is still here. Copy anything you want to keep before leaving."
      texts={texts}
      note="Leaving clears these drafts from this browser."
      closeLabel={leaveLabel}
      onClose={onLeave}
    />
  );
}

/** Texts to copy. Only the button closes it, because closing it clears texts. */
export function UnsavedTextsDialog({
  title,
  description,
  texts,
  note,
  closeLabel,
  onCopied,
  onClose,
}: {
  title: string;
  description: string;
  texts: readonly UnsavedText[];
  note: string;
  closeLabel: string;
  onCopied?: (ids: string[]) => void;
  onClose: () => void;
}) {
  const { toast } = useAccountToast();
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async (id: string, text: string) => {
    try {
      await copyText(text);
      setCopied(id);
      onCopied?.(id === "all" ? texts.map((item) => item.id) : [id]);
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(err, err instanceof Error ? err.message : "Could not copy to clipboard."),
        variant: "danger",
      });
    }
  };
  const copyAll = () => copy("all", texts.map(({ label, text }) => `${label}\n${text}`).join("\n\n"));

  return (
    <Dialog open>
      <DialogContent
        showClose={false}
        className="max-w-md!"
        onEscapeKeyDown={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DialogHeader className="pr-0!">
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <ul className="tb-menu-scroll max-h-64 space-y-2 overflow-y-auto">
          {texts.map(({ id, label, text }) => (
            <li
              key={id}
              className="rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3 dark:bg-surface"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs font-medium text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
                  {label}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Copy ${label}`}
                  onClick={() => void copy(id, text)}
                >
                  {copied === id ? (
                    <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copied === id ? "Copied" : "Copy"}</span>
                </Button>
              </div>
              <p className="mt-1 max-h-28 select-text overflow-y-auto whitespace-pre-wrap break-words text-sm text-ink pointer-coarse:text-[length:var(--tb-text-body)]">
                {text}
              </p>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {note}
        </p>
        <span role="status" className="sr-only">
          {copied ? "Copied" : ""}
        </span>
        <DialogFooter>
          {texts.length > 1 && (
            <Button variant="secondary" onClick={() => void copyAll()}>
              {copied === "all" ? "Copied" : "Copy all"}
            </Button>
          )}
          <Button variant="primary" className="min-w-0" onClick={onClose}>
            <span className="truncate">{closeLabel}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
