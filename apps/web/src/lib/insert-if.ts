import { getTableColumns, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { Db } from "../db";

/**
 * An insert that does nothing unless the condition holds when it is written. Two requests at the same moment can both
 * read that a task is free, but only one of them can write it. With `from`, the condition finds a row of that table, and
 * the new row can use what it holds.
 */
export function insertIf<T extends SQLiteTable>(
  db: Db,
  table: T,
  row: { [K in keyof T["$inferInsert"]]: T["$inferInsert"][K] | SQL },
  condition: SQL,
  from?: SQLiteTable,
) {
  const values = Object.keys(getTableColumns(table)).map((name) => sql`${(row as Record<string, unknown>)[name] ?? null}`);
  return db.insert(table).select(sql`SELECT ${sql.join(values, sql`, `)}${from ? sql` FROM ${from}` : sql``} WHERE ${condition}`);
}
