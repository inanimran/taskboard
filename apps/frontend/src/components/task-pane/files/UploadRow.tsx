import {
  CircleAlert,
  File as FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  type LucideIcon,
  Music,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import { useRef } from "react";
import { cn } from "../../../lib/cn";
import { isAudio, isImage, isVideo, sizeText } from "../../../lib/files";
import { type Upload, type UploadState, uploadMessage } from "../../../lib/uploadQueue";
import { Button } from "../../../ui";
import { useMaxFileBytes } from "./paneFiles";
import { uploads, useSent } from "./uploads";

export function iconOf(contentType: string): LucideIcon {
  if (isImage(contentType)) return ImageIcon;
  if (isVideo(contentType)) return Film;
  if (isAudio(contentType)) return Music;
  return contentType.startsWith("text/") || contentType === "application/pdf" ? FileText : FileIcon;
}

type Action = "Retry" | "Pick file" | "Cancel" | "Remove" | "Dismiss";
type Look = { tone: "quiet" | "danger" | "warning"; actions: [first: Action | null, second: Action] };

const LOOKS: Record<UploadState, Look> = {
  waiting: { tone: "quiet", actions: [null, "Cancel"] },
  uploading: { tone: "quiet", actions: [null, "Cancel"] },
  finishing: { tone: "quiet", actions: [null, "Cancel"] },
  failed: { tone: "danger", actions: ["Retry", "Remove"] },
  unreadable: { tone: "danger", actions: ["Pick file", "Remove"] },
  too_large: { tone: "danger", actions: [null, "Dismiss"] },
  workspace_full: { tone: "danger", actions: ["Retry", "Dismiss"] },
  disk_full: { tone: "danger", actions: ["Retry", "Dismiss"] },
  off: { tone: "danger", actions: [null, "Dismiss"] },
  offline: { tone: "warning", actions: ["Retry", "Cancel"] },
  interrupted: { tone: "warning", actions: ["Pick file", "Remove"] },
};

const TONES = {
  quiet: "border-border bg-surface-subtle",
  danger: "border-danger/40 bg-danger-soft",
  warning: "border-warning/40 bg-warning-soft",
};

/**
 * One upload that is under way or needs the person. Its two columns for actions stand at the right edge in every
 * state; what it says about itself is on their left, and takes the first one while that has no action.
 */
export function UploadRow({ upload, onRetry }: { upload: Upload; onRetry?: () => void }) {
  const { id, name, state } = upload;
  const sent = useSent(id);
  const { tone, actions } = LOOKS[state];
  const pickerRef = useRef<HTMLInputElement>(null);
  const maxBytes = useMaxFileBytes();
  const isQuiet = tone === "quiet";
  const percent = `${Math.min(99, Math.floor(sent * 100))}%`;
  const progress =
    state === "waiting" ? "Waiting…" : state === "finishing" ? "Finishing…" : `Uploading ${percent}`;
  const Icon = isQuiet
    ? upload.isImage
      ? ImageIcon
      : FileText
    : state === "offline"
      ? WifiOff
      : state === "interrupted"
        ? TriangleAlert
        : CircleAlert;

  const act = (action: Action) => {
    if (action === "Retry") {
      onRetry?.();
      uploads.retry(id);
    } else if (action === "Pick file") pickerRef.current?.click();
    else uploads.remove(id);
  };
  const [first, second] = actions;

  return (
    <div
      data-file=""
      data-upload={state}
      role={isQuiet ? undefined : tone === "danger" ? "alert" : "status"}
      className={cn(
        "cursor-default rounded-[var(--radius-md)] border px-2 py-1.5 text-left text-xs text-ink pointer-coarse:px-3 pointer-coarse:py-2 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-[18px]",
        TONES[tone],
      )}
    >
      <div className="flex min-w-0 items-center gap-x-2 pointer-coarse:flex-wrap pointer-coarse:gap-y-1">
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-accent",
          )}
          aria-hidden="true"
        />
        <span title={name} className={cn("min-w-0 flex-1", isQuiet ? "truncate" : "wrap-anywhere")}>
          {isQuiet ? name : uploadMessage(upload, sizeText)}
        </span>
        <span className="grid shrink-0 grid-cols-[minmax(64px,auto)_64px] items-center pointer-coarse:basis-full pointer-coarse:grid-cols-[1fr_88px_88px] pointer-coarse:gap-x-2">
          {first ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => act(first)}
              aria-label={first === "Pick file" ? `Pick file for ${name}` : `Retry ${name}`}
              className="w-full px-0! pointer-coarse:col-start-2 pointer-coarse:h-[var(--tb-control-h)]"
            >
              {first}
            </Button>
          ) : (
            <span className="text-right text-2xs whitespace-nowrap text-ink-muted tabular-nums pointer-coarse:col-span-2 pointer-coarse:text-left pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {isQuiet && progress}
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => act(second)}
            aria-label={`${second} ${name}`}
            className="col-start-2 w-full justify-start! pointer-coarse:col-start-3"
          >
            {second}
          </Button>
        </span>
      </div>
      {(state === "uploading" || state === "finishing") && (
        <div
          role="progressbar"
          aria-label={`Uploading ${name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(sent * 100)}
          className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-border"
        >
          <div
            className="h-full w-full origin-left bg-accent-solid transition-transform duration-100"
            style={{ transform: `scaleX(${sent})` }}
          />
        </div>
      )}
      {first === "Pick file" && (
        <input
          ref={pickerRef}
          type="file"
          hidden
          aria-hidden="true"
          tabIndex={-1}
          onChange={({ currentTarget }) => {
            const file = currentTarget.files?.[0];
            if (file) {
              onRetry?.();
              uploads.replace(id, file, maxBytes);
            }
            currentTarget.value = "";
          }}
        />
      )}
    </div>
  );
}

export function UploadRows({
  list,
  className,
  onRetry,
}: {
  list: readonly Upload[];
  className?: string;
  /** Runs before one is tried again, also with another file. */
  onRetry?: () => void;
}) {
  if (list.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {list.map((upload) => (
        <UploadRow key={upload.id} upload={upload} onRetry={onRetry} />
      ))}
    </div>
  );
}
