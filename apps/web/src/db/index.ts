import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";
import { ensureSchema } from "./migrate";

export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

// The databases this Worker has set up. Not the setup's promise: on Workers, a request can't wait for I/O that another
// request started, so the first few requests may each run it.
const ready = new WeakSet<D1Database>();

export async function getDb(d1: D1Database) {
  if (!ready.has(d1)) {
    await ensureSchema(d1);
    ready.add(d1);
  }
  return createDb(d1);
}

export type Db = ReturnType<typeof createDb>;
