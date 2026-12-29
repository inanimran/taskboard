import type { UserRole } from "@taskboard/client";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { copyText } from "../../../lib/clipboard";
import { roleLabel } from "../../../lib/peopleLogic";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "../../../ui";

export type ReadyLink = {
  kind: "invite" | "reset";
  role?: UserRole;
  username?: string;
  /** The workspace an invite leads into. */
  workspaceName?: string;
  url: string;
};

export function LinkReadyDialog({ link, onClose }: { link: ReadyLink | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();

  const close = () => {
    setCopied(false);
    onClose();
  };

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    if (!link) return;
    try {
      await copyText(link.url);
      setCopied(true);
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(err, err instanceof Error ? err.message : "Could not copy to clipboard."),
        variant: "danger",
      });
    }
  };

  const isReset = link?.kind === "reset";
  return (
    <Dialog open={Boolean(link)} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        {link && (
          <>
            <DialogHeader>
              <DialogTitle className="break-words">
                {isReset
                  ? link.username
                    ? `Reset link for ${link.username}`
                    : "Reset link ready"
                  : "Invite link ready"}
              </DialogTitle>
              <DialogDescription>
                {isReset
                  ? "Send this link yourself — taskboard does not send email."
                  : "Send this link to the person yourself — taskboard does not send email."}
              </DialogDescription>
            </DialogHeader>
            <div
              role="status"
              className="space-y-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning-soft p-3"
            >
              <p className="text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]">
                Copy this link now — you will not be able to see it again.
              </p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded-[var(--radius-sm)] bg-surface-subtle px-2 py-1 font-mono text-xs text-ink whitespace-nowrap">
                  {link.url}
                </code>
                <Button size="sm" variant="secondary" autoFocus onClick={() => void handleCopy()}>
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
              </div>
            </div>
            <p className="mt-3 break-words text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {isReset
                ? "Expires in 7 days · Works once"
                : `${link.workspaceName ? `Workspace: ${link.workspaceName} · ` : ""}Role: ${roleLabel(link.role ?? "member")} · Expires in 7 days · Works once`}
            </p>
            <span role="status" className="sr-only">
              {copied ? "Link copied" : ""}
            </span>
            <DialogFooter>
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
