import type { HTMLAttributes } from "react";
import { cn } from "../../../lib/cn";
import type { UploadPlace } from "../../../lib/uploadQueue";
import { useDropTarget } from "./paneFiles";

/** A text that a dropped file goes into. It lights up while a file is over it. */
export function DropBox({
  place,
  className,
  children,
  ...props
}: { place: UploadPlace } & HTMLAttributes<HTMLDivElement>) {
  const target = useDropTarget();
  return (
    <div data-drop={place} className={cn("relative", className)} {...props}>
      {children}
      {target === place && (
        <span
          role="status"
          className="tb-fade-in pointer-events-none absolute -inset-x-3 -inset-y-1 z-10 rounded-[var(--radius-md)] border-2 border-dashed border-accent bg-accent-soft"
        >
          <span className="sr-only">Drop to insert the file here</span>
        </span>
      )}
    </div>
  );
}
