/** Inter uppercase advances in `ch` at the larger touch size; digits and the dash are 1ch. */
const LETTERS = [
  1.125, 1.125, 1.25, 1.125, 1, 1, 1.25, 1.25, 0.375, 0.875, 1.125, 1, 1.5, 1.25, 1.25, 1, 1.25, 1, 1, 1,
  1.25, 1.125, 1.625, 1.125, 1.125, 1,
];
const MIN_WIDTH = 64;

function estimate(identifier: string): number {
  let width = 0;
  for (const char of identifier) {
    const code = char.charCodeAt(0);
    if ((char >= "0" && char <= "9") || char === "-") width += 1;
    else if (code >= 65 && code <= 90) width += LETTERS[code - 65] ?? 1.3;
    else width += 1.3;
  }
  return width;
}

/** CSS width for a shared column holding these ids, at least 64px. */
export function idColumnWidth(identifiers: Iterable<string>): string {
  let widest = 0;
  for (const identifier of identifiers) widest = Math.max(widest, estimate(identifier));
  if (widest === 0) return `${MIN_WIDTH}px`;
  return `max(${MIN_WIDTH}px, ${Number(widest.toFixed(2))}ch)`;
}

/** A conservative pixel width for the id column, used to decide the list's minimum width. */
export function idColumnPixels(identifiers: Iterable<string>): number {
  let widest = 0;
  for (const identifier of identifiers) widest = Math.max(widest, estimate(identifier));
  if (widest === 0) return MIN_WIDTH;
  return Math.max(MIN_WIDTH, Math.ceil(widest * 8));
}
