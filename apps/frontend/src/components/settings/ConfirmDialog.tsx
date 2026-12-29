import { type ReactNode, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useRequestGuard } from "../../lib/requestGuard";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui";
import { FormAlert } from "../FormAlert";

/**
 * Asks before a change that is hard to take back. Cancel has the focus, and the dialog stays open until
 * the server has said yes.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  danger = false,
  disabled = false,
  failure,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: ReactNode;
  /** A field below the description. */
  children?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  disabled?: boolean;
  /** What to say when it fails and the server gives no reason. */
  failure: string;
  /** Rejects when it did not work. What follows a success, also closing, is up to it. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const guard = useRequestGuard();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    guard.cancel();
    setBusy(false);
    setError(null);
    onClose();
  };

  const confirm = async () => {
    const claim = guard.begin();
    if (!claim) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      if (claim.current()) setError(errorMessage(err, failure));
    } finally {
      if (claim.current()) setBusy(false);
      claim.end();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      {open && (
        <DialogContent
          onOpenAutoFocus={(event) => {
            // A menu that is just closing takes the focus back once, after which the first field would get it.
            event.preventDefault();
            cancelRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-words">{title}</DialogTitle>
            <DialogDescription className="break-words">{description}</DialogDescription>
          </DialogHeader>
          {children}
          {error && (
            <div className={children ? "mt-3" : undefined}>
              <FormAlert>{error}</FormAlert>
            </div>
          )}
          <DialogFooter>
            <Button ref={cancelRef} variant="ghost" autoFocus disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              variant={danger ? "danger" : "primary"}
              loading={busy}
              disabled={disabled}
              onClick={() => void confirm()}
            >
              {confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
