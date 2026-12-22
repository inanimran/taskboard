import { backgroundModule, useBackgroundModule } from "../../lib/backgroundModule";
import { cn } from "../../lib/cn";
import type { MarkdownContentProps } from "./MarkdownContent";

const renderer = backgroundModule(() => import("./MarkdownContent"));

/** Loads the Markdown renderer, which is its own file. */
export const preloadMarkdown = renderer.preload;

/** Rendered, sanitised Markdown. Shows the plain text if the renderer can't be loaded. */
export function MarkdownView(props: MarkdownContentProps) {
  const loaded = useBackgroundModule(renderer);
  if (loaded.state === "ready") return <loaded.module.MarkdownContent {...props} />;
  return (
    <p
      className={cn(
        "whitespace-pre-wrap break-words",
        loaded.state === "waiting" && "invisible",
        props.className,
      )}
    >
      {props.value}
    </p>
  );
}
