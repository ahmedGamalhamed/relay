import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";
import { ensureSchema } from "./migrate";

export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export async function getDb(d1: D1Database) {
  await ensureSchema(d1);
  return createDb(d1);
}

export type Db = ReturnType<typeof createDb>;
