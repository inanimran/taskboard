import type { AgentChangeEntry, AgentChangesResult } from "@taskboard/client";
import { Bot, ChevronRight } from "lucide-react";
import { type Ref, useImperativeHandle, useMemo, useState } from "react";
import { errorMessage } from "../../api/client";
import { useMarkAgentChangesSeen } from "../../api/hooks";
import { cn } from "../../lib/cn";
import type { TimeFormat } from "../../lib/date";
import { Button, Kbd, useToast } from "../../ui";
import { historyTime, type Phrase } from "../task-pane/history";
import { MarkdownView } from "../task-pane/MarkdownView";
import { changedLines } from "../task-pane/notesText";
import { AnswerField } from "./AnswerField";
import { agentNames, describeEntry } from "./agentSentences";
import { Collapse } from "./Collapse";
import { momentText } from "./homeDates";
import { CARD } from "./SectionHeading";
import { ROW_ATTRIBUTE, type RowFocus } from "./useRowFocus";

const NOTE_LINES = 6;
const entryKey = (entry: AgentChangeEntry) => `entry:${entry.task.id}`;

export type AgentReviewHandle = {
  /** `A`: opens the review, or marks what it shows as seen. */
  advance: () => void;
  /** `R` on an entry, by its row key. */
  reply: (key: string) => void;
};

/** One quiet line while agents changed something since the owner last looked; it opens into the review. */
export function AgentReview({
  ref,
  changes,
  tz,
  timeFormat,
  now,
  appear,
  focus,
  onOpen,
}: {
  ref: Ref<AgentReviewHandle>;
  changes: AgentChangesResult | undefined;
  tz: string;
  timeFormat: TimeFormat;
  now: Date;
  appear: boolean;
  focus: RowFocus;
  onOpen: (identifier: string) => void;
}) {
  const markSeen = useMarkAgentChangesSeen();
  const { toast } = useToast();
  /** What the open review shows. Later changes wait, so nothing moves while reading or goes unread. */
  const [review, setReview] = useState<AgentChangesResult | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [replyKey, setReplyKey] = useState<string | null>(null);
  const [closing, setClosing] = useState<AgentChangesResult | null>(null);

  const live = changes && changes.total > 0 ? changes : null;
  const shown = review ?? live ?? closing;

  const start = (from: AgentChangesResult) => {
    setReview(from);
    setOpenKey(from.entries[0] ? entryKey(from.entries[0]) : null);
    setReplyKey(null);
  };
  const finish = () => {
    if (!review?.latestEventId) return;
    const seen = review;
    setClosing(seen);
    setReview(null);
    markSeen.mutate(seen.latestEventId as string, {
      onError: (error) =>
        toast({
          title: "Could not mark the changes as seen",
          description: errorMessage(error),
          variant: "danger",
          group: {
            key: "failed:mark-seen",
            title: (count) =>
              count > 1 ? `Could not mark changes as seen (${count})` : "Could not mark the changes as seen",
          },
        }),
    });
  };
  const advance = () => {
    if (review) finish();
    else if (live) start(live);
  };

  useImperativeHandle(ref, () => ({
    advance,
    reply: (key) => {
      const entry = review?.entries.find((candidate) => entryKey(candidate) === key);
      if (!entry || entry.task.deleted) return;
      setOpenKey(key);
      setReplyKey(key);
    },
  }));

  if (!shown) return null;
  const isOpen = review !== null;
  const newer = review && live && live.latestEventId !== review.latestEventId ? live : null;
  const hidden = shown.total - shown.entries.length;

  return (
    <Collapse open={Boolean(review ?? live)} appear={appear}>
      <section aria-label="Changes by agents" className="pb-5">
        <div className={CARD}>
          <div className="relative flex h-9 items-center gap-2 pr-1 pl-2 pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:h-auto pointer-coarse:pr-0">
            <span className="flex w-4 shrink-0 justify-center text-ink-secondary">
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <p className="min-w-0 truncate text-sm pointer-coarse:text-[length:var(--tb-text-body)]">
              <span className="font-medium text-ink">
                Agents changed {shown.total} {shown.total === 1 ? "task" : "tasks"}
              </span>
              {shown.seenAt && (
                <span className="text-ink-muted @max-md/home:hidden">
                  {" "}
                  since {momentText(shown.seenAt, now, tz, timeFormat)}
                </span>
              )}
            </p>
            <div className="ml-auto flex shrink-0 items-center">
              {newer && (
                <Button size="sm" variant="ghost" onClick={() => start(newer)}>
                  Show new changes
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={isOpen}
                aria-keyshortcuts="A"
                className={
                  isOpen
                    ? undefined
                    : "pointer-coarse:active:scale-none! pointer-coarse:after:absolute pointer-coarse:after:inset-0"
                }
                onClick={advance}
              >
                {isOpen ? "Mark all seen" : "Review"}
                <Kbd variant="plain" className="@max-md/home:hidden pointer-coarse:hidden">
                  A
                </Kbd>
              </Button>
            </div>
          </div>
          <Collapse open={isOpen}>
            <ul>
              {(review ?? closing)?.entries.map((entry) => {
                const key = entryKey(entry);
                return (
                  <Entry
                    key={key}
                    entry={entry}
                    tz={tz}
                    timeFormat={timeFormat}
                    now={now}
                    open={openKey === key}
                    replying={replyKey === key}
                    focus={focus}
                    onToggle={() => setOpenKey((current) => (current === key ? null : key))}
                    onReach={() => setOpenKey(key)}
                    onReply={(reply) => setReplyKey(reply ? key : null)}
                    onOpen={onOpen}
                  />
                );
              })}
            </ul>
            {hidden > 0 && (
              <p className="border-t border-border py-2 pr-2 pl-8 text-xs text-ink-muted">
                And {hidden} more, changed earlier.
              </p>
            )}
          </Collapse>
        </div>
      </section>
    </Collapse>
  );
}

function Entry({
  entry,
  tz,
  timeFormat,
  now,
  open,
  replying,
  focus,
  onToggle,
  onReach,
  onReply,
  onOpen,
}: {
  entry: AgentChangeEntry;
  tz: string;
  timeFormat: TimeFormat;
  now: Date;
  open: boolean;
  replying: boolean;
  focus: RowFocus;
  onToggle: () => void;
  /** Reached by keyboard. */
  onReach: () => void;
  onReply: (reply: boolean) => void;
  onOpen: (identifier: string) => void;
}) {
  const { task, changes } = entry;
  const key = entryKey(entry);
  const [replied, setReplied] = useState(false);
  const title = task.title ?? "Untitled task";
  const sentence = (
    <Sentence agents={agentNames(entry.agents)} parts={describeEntry(entry, tz, timeFormat)} />
  );
  const canOpen = !task.deleted && task.identifier !== null;
  const openTask = () => canOpen && task.identifier && onOpen(task.identifier);

  return (
    <li className="relative scroll-my-10 border-t border-border has-[[data-home-row]:focus-visible]:before:absolute has-[[data-home-row]:focus-visible]:before:inset-y-0 has-[[data-home-row]:focus-visible]:before:left-0 has-[[data-home-row]:focus-visible]:before:w-0.5 has-[[data-home-row]:focus-visible]:before:bg-accent">
      {/* biome-ignore lint/a11y/useSemanticElements: Enter opens the task and Space the entry, unlike a button */}
      <div
        {...{ [ROW_ATTRIBUTE]: key }}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-keyshortcuts="Enter R"
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            openTask();
          } else if (event.key === " ") {
            event.preventDefault();
            onToggle();
          }
        }}
        onFocus={(event) => {
          focus.rowProps.onFocus(event);
          if (event.currentTarget.matches(":focus-visible")) onReach();
        }}
        onBlur={focus.rowProps.onBlur}
        onPointerMove={(event) => focus.onPointerMove(event, key)}
        className="flex min-h-9 cursor-pointer items-start gap-2 py-2 pr-2 pl-2 outline-none transition-colors duration-100 hover:bg-surface-hover focus-visible:bg-surface-hover pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:items-center"
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center text-ink-muted">
          <ChevronRight
            className={cn("h-3.5 w-3.5 transition-transform duration-[120ms] ease-out", open && "rotate-90")}
            aria-hidden="true"
          />
        </span>
        <div
          className={cn("min-w-0 flex-1", !open && "@md/home:flex @md/home:items-baseline @md/home:gap-2")}
        >
          <p
            title={title}
            className={cn(
              "text-sm font-medium pointer-coarse:text-[length:var(--tb-text-body)]",
              task.deleted ? "text-ink-muted line-through" : "text-ink",
              open ? "break-words" : "max-w-full shrink-0 truncate @md/home:max-w-[60%]",
            )}
          >
            {title}
          </p>
          <p
            className={cn(
              "text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]",
              open ? "mt-0.5 break-words" : "min-w-0 truncate",
            )}
          >
            {sentence}
          </p>
        </div>
        <span className="shrink-0 text-xs leading-5 text-ink-secondary tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {historyTime(entry.lastChangeAt, tz, now, timeFormat)}
        </span>
      </div>
      {open && (
        <div className="tb-fade-in pr-2 pb-2 pl-8">
          {changes.comments.lastAgentComment && (
            <div className="mb-1 border-l-2 border-border-strong pl-3">
              <MarkdownView
                value={changes.comments.lastAgentComment}
                sourceTaskId={task.id}
                className="max-h-60 overflow-y-auto text-sm text-ink [&_:is(p,ul,ol,pre,blockquote)]:my-1.5"
              />
            </div>
          )}
          {changes.notes && <NoteLines from={changes.notes.from} to={changes.notes.to} />}
          {canOpen && (
            <div className="mt-1 -ml-2 flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => onReply(!replying)}>
                Reply
                <Kbd variant="plain" className="@max-md/home:hidden pointer-coarse:hidden">
                  R
                </Kbd>
              </Button>
              <Button size="sm" variant="ghost" onClick={openTask}>
                Open
                <Kbd variant="plain" className="@max-md/home:hidden pointer-coarse:hidden">
                  Enter
                </Kbd>
              </Button>
              {replied && (
                <span role="status" className="tb-fade-in ml-1 text-xs text-ink-muted">
                  Reply sent
                </span>
              )}
            </div>
          )}
          {replying && (
            <AnswerField
              taskId={task.id}
              boardId={task.boardId ?? undefined}
              label={`Reply on ${title}`}
              placeholder="Your reply"
              autoFocus
              onSend={() => {
                onReply(false);
                focus.focusKey(key);
                return () => onReply(true);
              }}
              onSent={() => setReplied(true)}
              className="mt-1"
            />
          )}
        </div>
      )}
    </li>
  );
}

function Sentence({ agents, parts }: { agents: string; parts: Phrase[] }) {
  return (
    <>
      {agents}{" "}
      {parts.map((phrase, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a sentence have no identity
        <span key={index}>
          {index > 0 && (index === parts.length - 1 ? " and " : ", ")}
          {phrase.map((part, at) =>
            typeof part === "string" ? (
              part
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              <span key={at} className="text-ink">
                {part.strong}
              </span>
            ),
          )}
        </span>
      ))}
    </>
  );
}

/** Only the lines of the notes that changed. */
function NoteLines({ from, to }: { from: string | null; to: string | null }) {
  const lines = useMemo(() => changedLines(from ?? "", to ?? ""), [from, to]);
  const rest = lines.length - NOTE_LINES;
  return (
    <div className="my-1 space-y-0.5 text-xs">
      {lines.slice(0, NOTE_LINES).map(({ kind, text }, index) => (
        <p
          // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat, and the list never changes
          key={index}
          className={cn(
            "flex gap-1.5 rounded-[var(--radius-sm)] px-1.5 py-1",
            kind === "added" ? "bg-success-soft text-ink" : "bg-danger-soft text-ink-secondary",
          )}
        >
          <span aria-hidden="true" className={kind === "added" ? "text-success" : "text-danger"}>
            {kind === "added" ? "+" : "−"}
          </span>
          <span className="sr-only">{kind === "added" ? "Added: " : "Removed: "}</span>
          <span className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words">{text}</span>
        </p>
      ))}
      {rest > 0 && (
        <p className="px-1.5 text-ink-muted">
          {rest} more changed {rest === 1 ? "line" : "lines"}
        </p>
      )}
    </div>
  );
}
