import { sql } from "drizzle-orm";

export function id(prefix = ""): string {
  const value = crypto.randomUUID();
  return prefix ? `${prefix}_${value}` : value;
}

export function now(): number {
  return Date.now();
}

// D1 takes at most 100 values in a query.
export function inBatches(ids: string[]) {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += 90) batches.push(ids.slice(start, start + 90));
  return batches;
}

/** Any number of ids as one value, for `inArray`. */
export const idList = (ids: string[]) => sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))`;

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "item";
}

export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}
