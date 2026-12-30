// How many cards of a long list are drawn.

/** To begin with. */
export const AT_ONCE = 15;

/**
 * The most to draw of a list that has changed, where `limit` and `most` held for it before. When cards have left, it is those
 * that were drawn, and as many after them as a list begins with. When some have come, or come back, only `limit` counts again.
 */
export function mostAfter(was: { id: string }[], now: { id: string }[], limit: number, most: number): number {
  if (now.length === was.length) return most;
  if (now.length > was.length) return Infinity;
  const drawn = new Set(was.slice(0, Math.min(limit, most)).map(({ id }) => id));
  return now.findLastIndex(({ id }) => drawn.has(id)) + 1 + AT_ONCE;
}
