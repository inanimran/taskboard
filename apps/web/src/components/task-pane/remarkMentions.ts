import { findMentions, type MentionMatch } from "@taskboard/core/browser";
import { mapSourceOffsetToValue } from "../../lib/mentions";

type MdastNode = {
  type: string;
  value?: string;
  children?: MdastNode[];
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
  data?: {
    hName?: string;
    hProperties?: Record<string, string>;
  };
};

const SKIP_TYPES = new Set([
  "code",
  "inlineCode",
  "link",
  "linkReference",
  "definition",
  "html",
  "image",
  "imageReference",
]);

function splitTextNode(
  node: MdastNode,
  source: string,
  matches: readonly MentionMatch[],
): MdastNode[] | null {
  const startOffset = node.position?.start?.offset;
  const endOffset = node.position?.end?.offset;
  const value = node.value;
  if (typeof startOffset !== "number" || typeof endOffset !== "number" || typeof value !== "string") {
    return null;
  }

  const hits = matches.filter((m) => m.start >= startOffset && m.end <= endOffset);
  if (hits.length === 0) return null;

  const sourceSlice = source.slice(startOffset, endOffset);
  const out: MdastNode[] = [];
  let cursor = 0;

  for (const match of hits) {
    const valStart = mapSourceOffsetToValue(sourceSlice, value, match.start - startOffset, match.raw);
    if (valStart === null || valStart < cursor) continue;
    if (valStart > cursor) {
      out.push({ type: "text", value: value.slice(cursor, valStart) });
    }
    out.push({
      type: "tbMention",
      data: {
        hName: "span",
        hProperties: {
          "data-tb-mention-text": match.text,
          "data-tb-mention-id": match.identifier,
          "data-tb-mention-raw": match.raw,
        },
      },
      children: [],
    });
    cursor = valStart + match.raw.length;
  }

  if (out.length === 0) return null;
  if (cursor < value.length) {
    out.push({ type: "text", value: value.slice(cursor) });
  }
  return out;
}

function walk(node: MdastNode, source: string, matches: readonly MentionMatch[]): void {
  if (SKIP_TYPES.has(node.type) || !node.children) return;
  const next: MdastNode[] = [];
  let changed = false;
  for (const child of node.children) {
    if (child.type === "text") {
      const replacement = splitTextNode(child, source, matches);
      if (replacement) {
        next.push(...replacement);
        changed = true;
        continue;
      }
    } else {
      walk(child, source, matches);
    }
    next.push(child);
  }
  if (changed) node.children = next;
}

/**
 * Remark plugin that marks exactly the `@KEY-N` tokens found by `@taskboard/core/browser`'s
 * `findMentions`, turning them into `data-tb-mention-*` spans for `MarkdownContent` to render.
 */
export function createRemarkMentions(source: string) {
  return function remarkMentionsPlugin() {
    const matches = findMentions(source);
    return (tree: MdastNode) => {
      if (matches.length === 0) return;
      walk(tree, source, matches);
    };
  };
}
