import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AutosaveView } from "./autosave";

const SLOT_ID = "task-save-status";

/** The place in the pane header where the title and the notes report their saves, so nothing below moves. */
export function SaveStatusSlot() {
  return (
    <span
      id={SLOT_ID}
      role="status"
      className="shrink-0 px-1 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)] [&>*:not(:last-child)]:hidden"
    />
  );
}

export function SaveStatus({ field }: { field: Pick<AutosaveView, "saving" | "savedRecently" | "unsaved"> }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(SLOT_ID)), []);
  if (!slot) return null;
  const status = field.saving ? (
    <span>Saving…</span>
  ) : field.unsaved ? (
    <span className="text-warning">Unsaved</span>
  ) : field.savedRecently ? (
    <span className="text-success">Saved</span>
  ) : null;
  return status && createPortal(status, slot);
}
