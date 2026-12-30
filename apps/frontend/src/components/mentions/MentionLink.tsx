import type { TaskMentionRef } from "@taskboard/client";
import { useStages } from "../../api/hooks";
import { shortenMentionTitle } from "../../lib/mentions";
import { useOpenTask } from "../../lib/useOpenTask";
import { Tooltip } from "../../ui";
import { StageIcon } from "../StageIcon";

export interface MentionLinkProps {
  mention: TaskMentionRef;
  onOpen?: (identifier: string) => void;
}

/**
 * Quiet inline link to a mentioned task: 12px stage circle (green check when done), id, and title
 * shortened at 60 characters, with the full title in a tooltip. Deleted tasks stay a muted id.
 */
export function MentionLink({ mention, onOpen }: MentionLinkProps) {
  const { openTask } = useOpenTask();
  const done = mention.status === "done";
  const { data: stages = [] } = useStages(mention.deleted || done ? undefined : mention.boardId);

  if (mention.deleted) {
    return (
      <span
        data-mention-deleted={mention.identifier}
        className="tb-mention-deleted"
        title="Task is in the trash"
      >
        {mention.identifier}
      </span>
    );
  }

  const fullTitle = mention.title?.trim() || "";
  const shortTitle = shortenMentionTitle(fullTitle);
  const stageIndex = mention.stageId ? stages.findIndex((s) => s.id === mention.stageId) : -1;
  const stage = stageIndex >= 0 ? stages[stageIndex] : undefined;

  const link = (
    <a
      href={`?task=${encodeURIComponent(mention.identifier)}`}
      data-mention-link={mention.identifier}
      data-done={done ? "true" : undefined}
      aria-label={fullTitle ? `Open ${mention.identifier} ${fullTitle}` : `Open ${mention.identifier}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (onOpen) onOpen(mention.identifier);
        else openTask(mention.identifier);
      }}
      className="tb-mention"
    >
      <span className="tb-mention-lead">
        <span className="tb-mention-icon">
          <StageIcon
            index={Math.max(stageIndex, 0)}
            count={stages.length}
            color={stage?.color}
            empty={!stage}
            done={done}
            className="h-3 w-3"
          />
        </span>
        <span className="tb-mention-id">{mention.identifier}</span>
      </span>
      {shortTitle && <span className="tb-mention-title">{shortTitle}</span>}
    </a>
  );

  return <Tooltip content={fullTitle || mention.identifier}>{link}</Tooltip>;
}
