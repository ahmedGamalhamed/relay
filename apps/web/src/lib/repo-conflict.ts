// True only when the database refused a write because another row has the same value in this column.
// drizzle wraps every failure in a message that quotes the whole query (which names the column), so look at the cause.
export function isConflict(error: unknown, column: string): boolean {
  const reason = String(error instanceof Error ? (error.cause ?? error.message) : error);
  return reason.includes("UNIQUE constraint failed") && reason.includes(column);
}

/** Another repo in the workspace has the repo key. */
export const isRepoConflict = (error: unknown) => isConflict(error, "repo_key");

export const ADDRESS_TAKEN = "Another repo in Versolle already has this address";
