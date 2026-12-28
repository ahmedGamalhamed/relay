// What teams and their columns have in common: their names, their places, and that a deleted team's row stays.
import { eq, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import { boardColumns, teams } from "../db/schema";

/**
 * The position of a deleted team. Its row and keys stay, so that its numbers still lead to their tickets. It is behind all
 * others and not before them, because PLACE_WORK in migrate.ts and a Worker from before this take the team that is first.
 */
export const DELETED = 1_000_000_000;
export const isLive = sql`${teams.position} < ${DELETED}`;

/** A name that somebody typed for a team or a column. */
export function readName(given: unknown): string {
  const name = typeof given === "string" ? given.trim() : "";
  if (!name || name.length > 100) throw new Error("Invalid name: use 1 to 100 characters");
  return name;
}

export function assertPlace(place: unknown) {
  if (!Number.isSafeInteger(place) || (place as number) < 0) throw new Error("Invalid position: use a whole number, 0 for the first");
}

export function assertFlag(name: string, value: unknown) {
  if (typeof value !== "boolean") throw new Error(`Invalid ${name}: use true or false`);
}

/**
 * Puts a team or a column at a place among `others`, 0 for the first, and numbers them all again. In the write itself, so
 * that two people who move different ones at once both get what they asked for.
 */
export function putAt(db: Db, table: typeof teams | typeof boardColumns, id: string, place: number, others: SQL) {
  const isIt = sql`id = ${id}`;
  const placed = sql`(
    SELECT id, ROW_NUMBER() OVER (ORDER BY CASE WHEN ${isIt} THEN ${place} - 0.5 ELSE place END) - 1 AS place
    FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY ${isIt} ORDER BY position, id) - 1 AS place FROM ${table} WHERE ${others})
  ) AS placed`;
  return db.update(table).set({ position: sql`placed.place` }).from(placed).where(eq(table.id, sql`placed.id`));
}
