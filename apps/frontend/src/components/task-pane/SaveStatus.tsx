import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { isActive } from "../../lib/uploadQueue";
import type { AutosaveView } from "./autosave";
import { useUploadsAt } from "./files/paneFiles";

const SLOT_ID = "task-save-status";

/** The place in the pane header where the title and the notes report their saves, so nothing below moves. */
export function SaveStatusSlot() {
  return (
    <span
      id={SLOT_ID}
      role="status"
      className="tb-save-status shrink-0 px-1 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
    />
  );
}

/** Files of this task on their way, wherever in the pane they belong. */
export function UploadStatus() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(SLOT_ID)), []);
  const list = useUploadsAt();
  const count = list.filter((upload) => isActive(upload) && upload.state !== "offline").length;
  if (!slot || count === 0) return null;
  return createPortal(
    <span data-uploading="" className="text-accent">
      {count === 1 ? "Uploading…" : `Uploading ${count} files…`}
    </span>,
    slot,
  );
}

export function SaveStatus({
  field,
}: {
  field: Pick<AutosaveView, "saving" | "savedRecently" | "unsaved" | "error" | "theirs">;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(SLOT_ID)), []);
  if (!slot) return null;
  const status = field.saving ? (
    <span>Saving…</span>
  ) : field.unsaved ? (
    <span
      data-failed={field.error !== null || field.theirs !== null ? "" : undefined}
      className="text-warning"
    >
      Unsaved
    </span>
  ) : field.savedRecently ? (
    <span className="text-success">Saved</span>
  ) : null;
  return status && createPortal(status, slot);
}
