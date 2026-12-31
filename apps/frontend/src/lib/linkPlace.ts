/**
 * Where the link to a file goes in a Markdown text, once the file is there. Until then the text holds
 * nothing about it, so nothing unfinished is ever saved: the place is remembered beside the text.
 */
export type Anchor = {
  /** Its position in the text, whose line breaks are all `\n`. */
  at: number;
  /** What stood around it, to find it again in a text that changed meanwhile. */
  before: string;
  after: string;
};

const AROUND = 40;

export const anchorAt = (text: string, at: number): Anchor => ({
  at,
  before: text.slice(Math.max(0, at - AROUND), at),
  after: text.slice(at, at + AROUND),
});

/** Every position in `text` where `part` starts. */
function* placesOf(text: string, part: string): Generator<number> {
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) yield at;
}

/** The position that `anchor` stands for in `text`; the end when nothing around it is left. */
export function findAnchor(text: string, { at, before, after }: Anchor): number {
  const nearest = (places: Iterable<number>) =>
    [...places].sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0];
  if (text.startsWith(before + after, at - before.length)) return at;
  if (before && after) {
    const found = nearest(placesOf(text, before + after));
    if (found !== undefined) return found + before.length;
  }
  const line = before.slice(before.lastIndexOf("\n") + 1);
  for (const part of [before, line]) {
    const found = part.trim() ? nearest(placesOf(text, part)) : undefined;
    if (found !== undefined) return found + part.length;
  }
  const next = after.trim() ? nearest(placesOf(text, after)) : undefined;
  return next ?? text.length;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The change that puts `link` on a line of its own after the line at `at`, and outside of code and tables. */
export function linkInsertion(
  text: string,
  at: number,
  link: string,
): { from: number; to: number; insert: string } {
  const lines = text.split("\n");
  let index = text.slice(0, at).split("\n").length - 1;
  const endOf = (line: number) => lines.slice(0, line + 1).join("\n").length;

  let open: { line: number; mark: string } | null = null;
  let isInCode = false;
  for (let line = 0; line < lines.length; line += 1) {
    const mark = FENCE.exec(lines[line] ?? "")?.[1];
    if (mark && !open) open = { line, mark };
    else if (mark && open && mark[0] === open.mark[0] && mark.length >= open.mark.length) {
      if (index >= open.line && index <= line) {
        index = line;
        isInCode = true;
      }
      open = null;
    }
  }
  if (open && index >= open.line) {
    // It never ends, so there is only a place before it.
    const from = open.line === 0 ? 0 : endOf(open.line - 1) + 1;
    return { from, to: from, insert: `${link}\n\n` };
  }
  let isInTable = false;
  if (!isInCode && lines[index]?.includes("|")) {
    let first = index;
    let last = index;
    while (lines[first - 1]?.includes("|")) first -= 1;
    while (lines[last + 1]?.trim()) last += 1;
    isInTable = lines.slice(first, last + 1).some((line) => line.includes("-") && TABLE_RULE.test(line));
    if (isInTable) index = last;
  }

  const line = lines[index] ?? "";
  const end = endOf(index);
  // Under a line of text, `---` and `===` make a heading of it.
  const below = /^\s*(?:=+|-+)\s*$/.test(lines[index + 1] ?? "") ? "\n" : "";
  if (!line.trim()) return { from: end - line.length, to: end, insert: link + below };
  return { from: end, to: end, insert: `${isInCode || isInTable ? "\n\n" : "\n"}${link}${below}` };
}

/** `text` with the link in it. Everything else stays as it is, also the kind of its line breaks. */
export function withLink(text: string, anchor: Anchor, link: string): string {
  const lineBreak = /\r\n?|\n/.exec(text)?.[0] ?? "\n";
  const plain = text.replace(/\r\n?/g, "\n");
  const { from, to, insert } = linkInsertion(plain, findAnchor(plain, anchor), link);
  const seek = (target: number) => {
    let found = 0;
    for (let at = 0; at < target; at += 1) found += text.startsWith("\r\n", found) ? 2 : 1;
    return found;
  };
  return text.slice(0, seek(from)) + insert.replaceAll("\n", lineBreak) + text.slice(seek(to));
}

/** Whether a text links to the same file already, by whatever name. */
export const hasLink = (text: string, link: string): boolean =>
  text.includes(link.slice(link.lastIndexOf("](")));

/**
 * `text` with the link in it, and where the files chosen `later` go now: behind it, when they were for the
 * same place.
 */
export function placeLink(
  text: string,
  anchor: Anchor,
  link: string,
  later: readonly Anchor[],
): { text: string; later: Anchor[] } {
  const next = withLink(text, anchor, link);
  const [before, after] = [text, next].map((one) => one.replace(/\r\n?/g, "\n")) as [string, string];
  const change = linkInsertion(before, findAnchor(before, anchor), link);
  const moved = later.map((other) => {
    const at = findAnchor(before, other);
    if (linkInsertion(before, at, link).from === change.from) {
      return anchorAt(after, change.from + change.insert.trimEnd().length);
    }
    return anchorAt(after, at <= change.from ? at : at + after.length - before.length);
  });
  return { text: next, later: moved };
}

/** `text` with the link on a line of its own at its end, for a field without a place for each file. */
export const withLinkAtEnd = (text: string, link: string): string =>
  text.trim() ? `${text.replace(/\n+$/, "")}\n${link}` : link;
