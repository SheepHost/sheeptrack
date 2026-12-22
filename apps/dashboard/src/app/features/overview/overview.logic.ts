/**
 * Whether the previous period was measured from its start, so that a comparison says something. A project created during that period has
 * empty first buckets that are not a quiet week but days without a tag: its growth would read "+4,558 %". Older projects, imported
 * history (a value in the first bucket) and servers that do not send the creation date compare as usual.
 */
export function measuredBefore(createdAt: string | undefined, from: Date, previous?: (number | null)[]): boolean {
  const created = Date.parse(createdAt ?? '');
  return !(created > from.getTime()) || !!previous?.[0];
}
