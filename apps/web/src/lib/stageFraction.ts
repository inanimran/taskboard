/** Portion of the stage pie to fill: position between the first (0) and last (1) stage. */
export function stageFraction(index: number, count: number): number {
  if (count <= 1) return 0;
  const clamped = Math.min(Math.max(index, 0), count - 1);
  return clamped / (count - 1);
}
