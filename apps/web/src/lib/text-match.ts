/** True when every word of the query is somewhere in the text, in any order and any case. */
export function matchesWords(query: string, text: string): boolean {
  const haystack = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}
