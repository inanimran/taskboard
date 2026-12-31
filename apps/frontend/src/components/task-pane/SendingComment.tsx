import { useMe } from "../../api/hooks";
import { ActorIcon } from "../history/ChangeSummary";
import type { Message } from "./drafts";
import { MarkdownView } from "./MarkdownView";

/** A comment on its way, in the place it will have in History. */
export function SendingComment({ taskId, message }: { taskId: string; message: Message }) {
  const { data: me } = useMe();
  return (
    <li className="-mx-2 flex gap-2 px-2 py-1">
      <ActorIcon agent={false} />
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center gap-2 text-sm pointer-coarse:h-auto pointer-coarse:min-h-6 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-6">
          <span className="min-w-0 truncate font-medium text-ink-secondary">{me?.user?.username}</span>
          <span className="ml-auto shrink-0 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            Sending…
          </span>
        </div>
        <MarkdownView
          value={message.text}
          sourceTaskId={taskId}
          className="tb-in-comment text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)] [&_:is(p,ul,ol,pre,blockquote)]:my-1.5"
        />
        {/* Where its buttons will be, so nothing moves when it arrives. */}
        <div className="hidden h-[var(--tb-hit-sm)] pointer-coarse:block" />
      </div>
    </li>
  );
}
