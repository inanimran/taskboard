import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { Dialog as RadixDialog } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../../lib/cn";
import { downloadUrl, originalUrl, previewUrl, sizeText } from "../../../lib/files";
import { Button, Dialog, DialogContent } from "../../../ui";
import { closeImage, stepImage, useImageView } from "./imageView";

/** An image in its original size. The small one shows until that is loaded, in the same place. */
export function ImageViewer() {
  const view = useImageView();
  const file = view?.images[view.at];
  return (
    <Dialog open={Boolean(file)} onOpenChange={(open) => !open && closeImage()}>
      {view && file && (
        <DialogContent
          aria-label="Image preview"
          aria-describedby={undefined}
          aria-labelledby={undefined}
          aria-modal="true"
          showClose={false}
          scrollable={false}
          bodyClassName="p-0"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            stepImage(event.key === "ArrowLeft" ? -1 : 1);
          }}
          className="h-[calc(100dvh-32px)] max-w-[1200px]! pointer-coarse:h-dvh pointer-coarse:max-h-none pointer-coarse:w-screen pointer-coarse:max-w-none! pointer-coarse:rounded-none pointer-coarse:border-0"
        >
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-3 pl-4 pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:gap-0 pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-1">
            <div className="flex min-w-0 flex-1 items-baseline gap-x-2 pointer-coarse:flex-col pointer-coarse:gap-0">
              <RadixDialog.Title
                title={file.name}
                className="min-w-0 max-w-full truncate text-sm font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
              >
                {file.name}
              </RadixDialog.Title>
              <span className="shrink-0 text-xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
                {[
                  file.width && file.height ? `${file.width}×${file.height}` : null,
                  file.size > 0 ? sizeText(file.size) : null,
                  view.images.length > 1 ? `${view.at + 1} of ${view.images.length}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <a
              href={downloadUrl(file.id)}
              download={file.name}
              aria-label={`Download ${file.name}`}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[var(--radius-md)] border border-border-strong bg-surface px-2 text-xs font-medium text-ink hover:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)] pointer-coarse:justify-center pointer-coarse:border-transparent pointer-coarse:bg-transparent"
            >
              <Download
                className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
              <span className="pointer-coarse:hidden">Download</span>
            </a>
            <OpenOriginal id={file.id} className="pointer-coarse:hidden" />
            <Button size="sm" variant="ghost" iconOnly aria-label="Close image view" onClick={closeImage}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </header>

          <div className="relative flex min-h-0 flex-1">
            <Picture key={file.id} id={file.id} name={file.name} width={file.width} height={file.height} />
            {view.images.length > 1 && (
              <div className="contents pointer-coarse:hidden">
                <Button
                  iconOnly
                  aria-label="Previous image"
                  disabled={view.at === 0}
                  onClick={() => stepImage(-1)}
                  className="absolute top-1/2 left-3 -translate-y-1/2"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
                <Button
                  iconOnly
                  aria-label="Next image"
                  disabled={view.at === view.images.length - 1}
                  onClick={() => stepImage(1)}
                  className="absolute top-1/2 right-3 -translate-y-1/2"
                >
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </div>
            )}
          </div>

          <footer className="hidden shrink-0 items-center justify-between border-t border-border px-2 pt-1 pb-[max(4px,env(safe-area-inset-bottom))] pointer-coarse:flex">
            {view.images.length > 1 && (
              <Button
                variant="ghost"
                aria-label="Previous image"
                disabled={view.at === 0}
                onClick={() => stepImage(-1)}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Prev
              </Button>
            )}
            <OpenOriginal id={file.id} className="mx-auto" />
            {view.images.length > 1 && (
              <Button
                variant="ghost"
                aria-label="Next image"
                disabled={view.at === view.images.length - 1}
                onClick={() => stepImage(1)}
              >
                Next
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
          </footer>
        </DialogContent>
      )}
    </Dialog>
  );
}

const OpenOriginal = ({ id, className }: { id: string; className?: string }) => (
  <a
    href={originalUrl(id)}
    target="_blank"
    rel="noopener noreferrer"
    className={cn(
      "inline-flex h-6 shrink-0 items-center rounded-[var(--radius-md)] px-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-4 pointer-coarse:text-[length:var(--tb-text-body)]",
      className,
    )}
  >
    Open original
  </a>
);

/** Fits the window at first; a click shows every pixel of an image that is larger, and scrolls. */
function Picture({
  id,
  name,
  width,
  height,
}: {
  id: string;
  name: string;
  width: number | null;
  height: number | null;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [isLarge, setIsLarge] = useState(false);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => setRoom({ width: box.clientWidth, height: box.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, []);

  if (state === "failed") {
    return (
      <p role="alert" className="m-auto p-4 text-sm text-ink-secondary">
        Could not load this image.
      </p>
    );
  }
  const scale = width && height ? Math.min(1, room.width / width, room.height / height) : 1;
  const shown = isLarge ? 1 : scale;
  const size = width && height ? { width: width * shown, height: height * shown } : undefined;
  return (
    <div className="absolute inset-0 bg-column p-6 px-14 pointer-coarse:p-2">
      <div ref={boxRef} className="flex h-full w-full overflow-auto [scrollbar-gutter:auto]">
        <button
          type="button"
          disabled={scale === 1}
          aria-label={isLarge ? "Fit to window" : "Show every pixel"}
          onClick={() => setIsLarge(!isLarge)}
          className={cn(
            "relative m-auto shrink-0",
            scale < 1 && (isLarge ? "cursor-zoom-out" : "cursor-zoom-in"),
          )}
          style={size}
        >
          {state === "loading" && (
            <img src={previewUrl(id)} alt="" draggable={false} className="absolute inset-0 h-full w-full" />
          )}
          <img
            src={originalUrl(id)}
            alt={name}
            draggable={false}
            onLoad={() => setState("ready")}
            onError={() => setState("failed")}
            className={cn("relative block", size ? "h-full w-full" : "max-h-full max-w-full")}
          />
        </button>
      </div>
    </div>
  );
}
