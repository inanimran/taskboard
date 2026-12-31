import { useQueryClient } from "@tanstack/react-query";
import type { TaskFile, TaskMentionRef } from "@taskboard/client";
import { FILE_PATH } from "@taskboard/core/browser";
import {
  Children,
  createContext,
  memo,
  type ReactElement,
  type ReactNode,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "../../lib/cn";
import { fileIdOf } from "../../lib/files";
import { getPickedMentions, lookupCachedMentionRef, subscribePickedMentions } from "../../lib/mentionStore";
import { resolveMentionRef } from "../../lib/mentions";
import { focusWhileScrollable } from "../../lib/scrollFocus";
import { MentionLink } from "../mentions/MentionLink";
import { InlineFile, TextFilesContext } from "./files/InlineFile";
import { sanitizeMarkdownUrl } from "./markdownUrl";
import { remarkFileLines } from "./remarkFileLines";
import { createRemarkMentions } from "./remarkMentions";

type MentionRenderContextValue = {
  mentions?: readonly TaskMentionRef[];
  sourceTaskId?: string;
};

const MentionRenderContext = createContext<MentionRenderContextValue>({});

let pickedSnapshotVersion = 0;
const subscribePicked = (listener: () => void) =>
  subscribePickedMentions(() => {
    pickedSnapshotVersion += 1;
    listener();
  });
const getPickedSnapshot = () => pickedSnapshotVersion;

function MarkdownMention({ text, identifier, raw }: { text: string; identifier: string; raw: string }) {
  const ctx = useContext(MentionRenderContext);
  const qc = useQueryClient();
  // Re-evaluate immediately when a mention was just picked locally before the server responds.
  useSyncExternalStore(subscribePicked, getPickedSnapshot, getPickedSnapshot);

  const ref = resolveMentionRef(
    { text, identifier },
    {
      mentions: ctx.mentions,
      picked: getPickedMentions(qc),
      lookupTask: (id) => lookupCachedMentionRef(qc, id),
      sourceTaskId: ctx.sourceTaskId,
    },
  );
  if (!ref) return <>{raw}</>;
  return <MentionLink mention={ref} />;
}

function DeferredMarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const [loaded, setLoaded] = useState(false);
  const safeSrc = src ? sanitizeMarkdownUrl(src, false) : "";
  const label = alt?.trim() || "image";

  if (!safeSrc) {
    return <span className="text-ink-muted">[Image: {label}]</span>;
  }

  if (!loaded) {
    return (
      <a
        href={safeSrc}
        onClick={(e) => {
          e.preventDefault();
          setLoaded(true);
        }}
        className="cursor-pointer"
      >
        Image: {label} (click to load)
      </a>
    );
  }

  return (
    <img
      src={safeSrc}
      alt={alt ?? ""}
      loading="lazy"
      className="my-2 max-w-full rounded-[var(--radius-md)] border border-border"
    />
  );
}

const codeBox = (box: HTMLElement | null) => (box ? focusWhileScrollable(box, "Code") : undefined);
const tableBox = (box: HTMLElement | null) => (box ? focusWhileScrollable(box, "Table") : undefined);

/** Text wraps between words in a cell of a sensible width; a long word makes it wider. */
const Cell = ({ children }: { children?: ReactNode }) => (
  <div className="tb-table-cell">
    <div>{children}</div>
  </div>
);

const textOf = (children: ReactNode): string =>
  Children.toArray(children)
    .map((child) => (typeof child === "string" ? child : ""))
    .join("");

const COMPONENTS: Components = {
  a: ({ href, children, node, ...props }) => {
    const id = href ? fileIdOf(href) : null;
    if (id) {
      const isAlone = "dataFileAlone" in (node?.properties ?? {});
      return <InlineFile id={id} name={textOf(children)} isPicture={false} isAlone={isAlone} />;
    }
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
        {children}
      </a>
    ) : (
      children
    );
  },
  img: ({ src, alt }) => {
    const id = typeof src === "string" ? fileIdOf(src) : null;
    if (id) return <InlineFile id={id} name={alt ?? ""} isPicture isAlone />;
    return <DeferredMarkdownImage src={typeof src === "string" ? src : undefined} alt={alt} />;
  },
  pre: ({ node: _node, className, ...props }) => (
    <pre ref={codeBox} className={cn("tb-scroll-thin", className)} {...props} />
  ),
  table: ({ node: _node, ...props }) => (
    <div ref={tableBox} className="tb-scroll-thin my-3 max-w-full overflow-x-auto">
      <table {...props} />
    </div>
  ),
  th: ({ node: _node, children, ...props }) => (
    <th {...props}>
      <Cell>{children}</Cell>
    </th>
  ),
  td: ({ node: _node, children, ...props }) => (
    <td {...props}>
      <Cell>{children}</Cell>
    </td>
  ),
  span: ({ node: _node, ...props }) => {
    const data = props as Record<string, unknown>;
    const text = data["data-tb-mention-text"];
    const identifier = data["data-tb-mention-id"];
    const raw = data["data-tb-mention-raw"];
    if (typeof text === "string" && typeof identifier === "string" && typeof raw === "string") {
      return <MarkdownMention text={text} identifier={identifier} raw={raw} />;
    }
    return <span {...props} />;
  },
};

const PROSE = cn(
  "min-w-0 break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
  "[&_h1]:mt-4 [&_h1]:mb-1 [&_h1]:text-lg [&_h1]:font-semibold",
  "[&_:is(h2,h3,h4,h5,h6)]:mt-4 [&_:is(h2,h3,h4,h5,h6)]:mb-1 [&_:is(h2,h3,h4,h5,h6)]:font-semibold",
  "[&_strong]:font-semibold [&_a]:text-accent [&_a:hover]:underline [&_a]:underline-offset-2",
  "[&_:is(p,ul,ol,pre,blockquote,table)]:my-3 [&_li>:is(p,ul,ol)]:my-0",
  "[&_:is(h1,h2,h3,h4,h5,h6)+*]:mt-1!",
  "[&_ul]:list-disc [&_ol]:list-decimal [&_:is(ul,ol)]:pl-5 [&_.contains-task-list]:list-none [&_.contains-task-list]:pl-0 [&_li>input]:mr-1.5",
  "[&_code]:rounded-[var(--radius-sm)] [&_code]:bg-surface-subtle [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs",
  "[&_pre]:overflow-x-auto [&_pre]:whitespace-pre [&_pre]:rounded-[var(--radius-md)] [&_pre]:bg-surface-subtle [&_pre]:px-3 [&_pre]:py-2 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:leading-5 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-border-strong [&_blockquote]:pl-3 [&_blockquote]:text-ink-secondary",
  "[&_hr]:my-4 [&_hr]:border-border",
  "[&_table]:my-0 [&_table]:w-max [&_table]:min-w-full [&_table]:border-collapse [&_:is(th,td)]:border [&_:is(th,td)]:border-border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_th]:text-left [&_th]:font-semibold [&_td]:break-normal",
);

export interface MarkdownContentProps {
  value: string;
  mentions?: readonly TaskMentionRef[];
  /** The files the text links to; without them each is asked for. */
  files?: readonly TaskFile[];
  sourceTaskId?: string;
  className?: string;
}

export const MarkdownContent = memo(function MarkdownContent({
  value,
  mentions,
  files,
  sourceTaskId,
  className,
}: MarkdownContentProps) {
  const content = useMemo(() => render(value), [value]);
  const mentionCtx = useMemo(() => ({ mentions, sourceTaskId }), [mentions, sourceTaskId]);
  const around = useContext(TextFilesContext);
  const textFiles = useMemo(
    () => (files?.length ? { files: [...files, ...around.files], images: around.images } : around),
    [files, around],
  );
  return (
    <MentionRenderContext.Provider value={mentionCtx}>
      <TextFilesContext value={textFiles}>
        <div className={cn(PROSE, className)}>{content}</div>
      </TextFilesContext>
    </MentionRenderContext.Provider>
  );
});

/** Texts rendered before, newest last: parsing is most of the work when a task opens again. */
const rendered = new Map<string, ReactElement>();
const RENDERED_MAX = 200;

function render(value: string): ReactElement {
  const element =
    rendered.get(value) ??
    // Called rather than rendered: it has no state, and this way its result can be kept.
    Markdown({
      children: value,
      remarkPlugins: [
        remarkGfm,
        ...(value.includes("@") ? [createRemarkMentions(value)] : []),
        ...(value.includes(FILE_PATH) ? [remarkFileLines] : []),
      ],
      urlTransform: (url) => sanitizeMarkdownUrl(url, true),
      components: COMPONENTS,
    });
  rendered.delete(value);
  rendered.set(value, element);
  if (rendered.size > RENDERED_MAX) rendered.delete(rendered.keys().next().value ?? "");
  return element;
}
