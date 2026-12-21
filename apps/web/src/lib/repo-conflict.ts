// True only when the database refused a write because another project in the workspace has the repo key.
// drizzle wraps every failure in a message that quotes the whole query (which names repo_key), so look at the cause.
export function isRepoConflict(error: unknown): boolean {
  const reason = String(error instanceof Error ? (error.cause ?? error.message) : error);
  return reason.includes("UNIQUE constraint failed") && reason.includes("repo_key");
}
