import { FILE_PATH } from "@taskboard/core/browser";

/** A link to an uploaded file, whose address says nothing to a reader. */
const FILE_LINK = new RegExp(`!?\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(${FILE_PATH}[0-9a-fA-F-]{36}\\)`, "g");

/** Markdown marks that would only be noise in a one-line preview. */
export function plainText(body: string): string {
  return body
    .replace(FILE_LINK, (_link, name: string) => name.replace(/\\(?=[\\[\]`*_<>~&])/g, ""))
    .replace(/[*_`#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
