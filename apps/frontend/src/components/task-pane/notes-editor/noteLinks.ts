import type { EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { sanitizeMarkdownUrl } from "../markdownUrl";

/** Where `[text][name]` links go, by name. */
export type References = ReadonlyMap<string, string>;

const NONE: References = new Map();

const nameOf = (label: string) =>
  label
    .replace(/^\[|\]$/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

export function readReferences(state: EditorState, tree: Tree): References {
  let found: Map<string, string> | null = null;
  tree.iterate({
    enter(node) {
      if (node.name === "LinkReference") {
        const label = node.node.getChild("LinkLabel");
        const url = node.node.getChild("URL");
        if (!label || !url) return false;
        const name = nameOf(state.sliceDoc(label.from, label.to));
        found ??= new Map();
        if (!found.has(name)) found.set(name, state.sliceDoc(url.from, url.to));
        return false;
      }
      // Definitions stand on their own, never inside a text.
      return !/^(Paragraph|Task|ATXHeading\d|SetextHeading\d|FencedCode|CodeBlock|Table)$/.test(node.name);
    },
  });
  return found ?? NONE;
}

export const sameReferences = (a: References, b: References) =>
  a === b || (a.size === b.size && [...a].every(([name, url]) => b.get(name) === url));

/** What an entity such as `&amp;` stands for. */
export function decodeEntity(entity: string): string {
  // The content of a textarea is only ever text.
  const field = document.createElement("textarea");
  field.innerHTML = entity;
  return field.value;
}

/** Text as it is read, without the backslashes and entities it is written with. */
export const plainOf = (raw: string) =>
  raw.replace(
    /\\([!-/:-@[-`{-~])|&(?:#\d+|#x[\da-f]+|\w+);/gi,
    (written, sign?: string) => sign ?? decodeEntity(written),
  );

const cleanUrl = (raw: string) => plainOf(raw.replace(/^<|>$/g, ""));

export type LinkParts = {
  /** The address as written, not checked yet. */
  url: string;
  /** The part that is read. */
  from: number;
  to: number;
};

/** Reads a `Link`, `Image`, `Autolink` or bare `URL`. Null for brackets that aren't a link after all. */
export function readLink(state: EditorState, node: SyntaxNode, references: References): LinkParts | null {
  if (node.name === "URL" || node.name === "Autolink") {
    const url = node.name === "URL" ? node : node.getChild("URL");
    if (!url) return null;
    const text = state.sliceDoc(url.from, url.to);
    const isMail = /^[^:/]+@[^/]+$/.test(text);
    const address = isMail ? `mailto:${text}` : /^www\./i.test(text) ? `http://${text}` : cleanUrl(text);
    return { url: address, from: url.from, to: url.to };
  }
  const [open, close] = node.getChildren("LinkMark");
  if (!open || !close) return null;
  // The text of a link can hold an address of its own.
  const url = node.getChildren("URL").find((child) => child.from >= close.to);
  const label = node.getChild("LinkLabel");
  const from = open.to;
  const to = close.from;
  if (url) return { url: cleanUrl(state.sliceDoc(url.from, url.to)), from, to };
  // `[text]()` goes nowhere; `[text]` and `[text][name]` need a definition.
  if (state.sliceDoc(close.to, close.to + 1) === "(" && node.to > close.to) return { url: "", from, to };
  const written = label ? nameOf(state.sliceDoc(label.from, label.to)) : "";
  const target = references.get(written || nameOf(state.sliceDoc(from, to)));
  return target === undefined ? null : { url: cleanUrl(target), from, to };
}

export const safeLinkUrl = (url: string) => sanitizeMarkdownUrl(url, true);
export const safeImageUrl = (url: string) => sanitizeMarkdownUrl(url, false);
