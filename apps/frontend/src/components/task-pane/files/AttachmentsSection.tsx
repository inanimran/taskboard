import type { Task, TaskAttachment } from "@taskboard/client";
import { Download, Plus, Trash2 } from "lucide-react";
import { useContext, useRef } from "react";
import { useMe } from "../../../api/hooks";
import { useRemoveAttachment } from "../../../api/hooks/attachments";
import { cn } from "../../../lib/cn";
import { downloadUrl, previewUrl, sizeText, typeText } from "../../../lib/files";
import { Button } from "../../../ui";
import { TextFilesContext } from "./InlineFile";
import { openImage } from "./imageView";
import { usePaneFiles, useUploadsAt } from "./paneFiles";
import { iconOf, UploadRows } from "./UploadRow";

/**
 * Files on the task itself. Those in the description and in comments show there and not here. With uploads
 * turned off they can still be opened and saved, as long as the server can read them.
 */
export function AttachmentsSection({ task }: { task: Task }) {
  const { data: me } = useMe();
  const { canAttach, pick } = usePaneFiles();
  const waiting = useUploadsAt("task");
  const listRef = useRef<HTMLDivElement>(null);
  const remove = useRemoveAttachment();
  const attachments = task.attachments ?? [];
  if (!me?.files?.canOpen || attachments.length + waiting.length === 0) return null;

  const onRemove = (attachment: TaskAttachment, at: number) => {
    void remove(attachment);
    // The focus goes on to the next row, whose button takes this place.
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const rows = listRef.current?.querySelectorAll<HTMLElement>("[data-attachment] > :first-child");
      (rows?.[at] ?? rows?.[at - 1])?.focus({ preventScroll: true });
    });
  };

  return (
    <section aria-label="Attachments" className="mt-6">
      <div className="mb-1 flex h-6 items-center gap-2 pointer-coarse:h-auto pointer-coarse:min-h-[var(--tb-control-h)]">
        <h3 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
          Attachments
        </h3>
        {attachments.length > 0 && (
          <span className="text-xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {attachments.length}
          </span>
        )}
        {canAttach && (
          <Button
            size="sm"
            variant="ghost"
            aria-label="Add attachment"
            onClick={() => pick("task")}
            className="-mr-2 ml-auto"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add
          </Button>
        )}
      </div>
      <div ref={listRef} className="flex flex-col gap-1.5">
        {attachments.map((attachment, at) => (
          <AttachmentRow
            key={attachment.id}
            attachment={attachment}
            onRemove={canAttach ? () => onRemove(attachment, at) : undefined}
          />
        ))}
        <UploadRows list={waiting} />
      </div>
    </section>
  );
}

const ACTION =
  "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-md)] text-ink-muted pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)] pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]";

function AttachmentRow({ attachment, onRemove }: { attachment: TaskAttachment; onRemove?: () => void }) {
  const { file } = attachment;
  const { images } = useContext(TextFilesContext);
  const Icon = iconOf(file.contentType);
  const facts = [typeText(file), sizeText(file.size)];
  // Its ring reaches over the whole row, which is one large target.
  const main =
    "flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none after:absolute after:inset-0 after:rounded-[var(--radius-md)] focus-visible:after:outline-2 focus-visible:after:outline-accent";
  const content = (
    <>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border border-border bg-surface-subtle text-ink-muted pointer-coarse:h-9 pointer-coarse:w-9">
        {file.hasPreview ? (
          <img
            src={previewUrl(file.id)}
            alt=""
            loading="lazy"
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : (
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span
          title={file.name}
          className="block truncate text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
        >
          {file.name}
        </span>
        <span className="block text-2xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {facts.join(" · ")}
        </span>
      </span>
    </>
  );
  return (
    <div
      data-attachment={attachment.id}
      className="group/file relative flex min-h-11 items-center gap-2 rounded-[var(--radius-md)] border border-border px-2 py-1 transition-colors duration-100 hover:bg-surface-hover pointer-coarse:min-h-14 pointer-coarse:gap-0 pointer-coarse:pr-1"
    >
      {file.hasPreview ? (
        <button
          type="button"
          aria-label={`View ${file.name} full size`}
          onClick={() => openImage(file, images)}
          className={main}
        >
          {content}
        </button>
      ) : (
        <a
          href={downloadUrl(file.id)}
          download={file.name}
          draggable={false}
          aria-label={`Download ${[file.name, ...facts].join(", ")}`}
          className={main}
        >
          {content}
        </a>
      )}
      <span className="relative z-10 flex shrink-0 items-center opacity-0 transition-opacity duration-100 group-focus-within/file:opacity-100 group-hover/file:opacity-100 pointer-coarse:opacity-100">
        <a
          href={downloadUrl(file.id)}
          download={file.name}
          draggable={false}
          aria-label={`Download ${file.name}`}
          title="Download"
          className={cn(ACTION, "hover:bg-surface-active hover:text-ink")}
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
        {onRemove && (
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            title="Remove"
            onClick={onRemove}
            className={cn(ACTION, "hover:bg-danger-soft hover:text-danger")}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </span>
    </div>
  );
}
