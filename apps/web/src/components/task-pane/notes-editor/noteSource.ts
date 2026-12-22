import type { ChangeSet } from "@codemirror/state";

/** The editor only knows `\n`. The notes keep the line breaks they came with. */
export const toDocument = (source: string) => source.replace(/\r\n?/g, "\n");

/**
 * Applies an edit made to `toDocument(source)` to the source itself. Whatever the edit didn't touch stays
 * as it was, byte for byte; what it adds gets the line breaks the source already uses.
 */
export function applyToSource(source: string, changes: ChangeSet): string {
  const lineBreak = /\r\n?|\n/.exec(source)?.[0] ?? "\n";
  const hasPairs = source.includes("\r\n");
  // The same place, in the source and in the document.
  let at = 0;
  let documentAt = 0;
  const seek = (target: number) => {
    let found = at;
    let position = documentAt;
    while (hasPairs) {
      const pair = source.indexOf("\r\n", found);
      if (pair < 0 || pair - found >= target - position) break;
      position += pair - found + 1;
      found = pair + 2;
    }
    return found + target - position;
  };

  let result = "";
  const add = (part: string) => {
    // Two breaks that end up side by side must not turn into one.
    if (part.startsWith("\n") && result.endsWith("\r")) result = `${result.slice(0, -1)}\n`;
    result += part;
  };
  changes.iterChanges((from, to, _fromNow, _toNow, inserted) => {
    const start = seek(from);
    add(source.slice(at, start));
    at = start;
    documentAt = from;
    at = seek(to);
    documentAt = to;
    add(inserted.sliceString(0, inserted.length, lineBreak));
  });
  add(source.slice(at));
  return result;
}
