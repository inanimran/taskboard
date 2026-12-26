/** Markdown marks that would only be noise in a one-line preview. */
export function plainText(body: string): string {
  return body
    .replace(/[*_`#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
