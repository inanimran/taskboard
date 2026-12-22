type WithText = { id: string; text: string };

const sameText = (a: string, b: string) => a.trim() === b.trim();

/**
 * A failed add is kept in the list until it succeeds or is discarded. A fresh failure replaces its
 * source only when the text is the same; edited text keeps the source so nothing typed is lost.
 */
export function settleFailedAddsOnFailure<T extends WithText>(
  list: T[],
  sourceId: string | null,
  replacement: T,
): T[] {
  const source = sourceId ? list.find((add) => add.id === sourceId) : undefined;
  const removeSource = Boolean(source && sameText(source.text, replacement.text));
  return [...list.filter((add) => !(removeSource && add.id === sourceId)), replacement];
}

/** Removes the source of a successful submit only when that same text was submitted. */
export function settleFailedAddsOnSuccess<T extends WithText>(
  list: T[],
  sourceId: string | null,
  submittedText: string,
): T[] {
  if (!sourceId) return list;
  const source = list.find((add) => add.id === sourceId);
  if (!source || !sameText(source.text, submittedText)) return list;
  return list.filter((add) => add.id !== sourceId);
}

/** Hide only the failed add whose exact text is still in the field; clearing it brings it back. */
export function visibleFailedAdds<T extends WithText>(
  list: readonly T[],
  { text, editingId }: { text: string; editingId: string | null },
): T[] {
  return list.filter((add) => !(add.id === editingId && add.text === text));
}
