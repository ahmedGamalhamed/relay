// A ticket's repo: who may change it, what goes with it, and which work on the ticket counts in the repo it has.
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { activity, repos, sessions, workItems } from "../db/schema";
import { asRead, KEEPS_CHANGING, TRIES } from "./as-read";
import { activityRow } from "./handoff";
import { now } from "./ids";
import { insertIf } from "./insert-if";
import { NO_PROOF } from "./proof";
import { ownChecks, type RepoRow } from "./repos";
import type { WorkRow } from "./work";
import type { By } from "./work-status";

const ONLY_A_PERSON = "Nothing was saved: only a person can change or remove a ticket's repo, in the app.";

/**
 * The repo that a piece of work on a ticket was done in: the one of its session. Work without a session was in the repo
 * the ticket has, unless that changed since, or the ticket's last session was `elsewhere`, in another repo: an agent can
 * send its handoff again after the change. Then it is undefined, as nobody can tell. Work counts for the ticket when this
 * is the ticket's own repo, so null for a ticket without one.
 */
export function repoOfWork(
  { repoId, repoChangedAt }: Pick<WorkRow, "repoId" | "repoChangedAt">,
  session: { repoId: string | null } | undefined,
  at: number,
  elsewhere: boolean,
) {
  if (session) return session.repoId;
  return repoChangedAt === null || (at > repoChangedAt && !elsewhere) ? repoId : undefined;
}

/** The workspace's repo with this id. Null for none. */
export async function repoOf(db: Db, workspaceId: string, repoId: string | null | undefined): Promise<RepoRow | null> {
  if (!repoId) return null;
  const repo = await db.select().from(repos).where(and(eq(repos.id, repoId), eq(repos.workspaceId, workspaceId))).get();
  if (!repo) throw new Error("Repo not found");
  return repo;
}

/**
 * Gives a ticket's sessions that have no repo the one the ticket has now, so that their work counts. It goes in the batch
 * that gives a ticket without a repo one, after that write.
 */
export const sessionsFollow = (db: Db, workItemId: string) =>
  db
    .update(sessions)
    .set({ repoId: sql`(SELECT project_id FROM work_items WHERE id = ${workItemId})` })
    .where(and(eq(sessions.workItemId, workItemId), isNull(sessions.repoId)));

type RepoChange = {
  fields: Partial<WorkRow>; // what the ticket has after it
  set: { [K in keyof WorkRow]?: WorkRow[K] | SQL }; // the same, for the write
  adds: (still: SQL) => BatchItem<"sqlite">[]; // before that write
  ends: BatchItem<"sqlite">[]; // after it
};

/** Why they can't give the ticket this repo, if so. An agent can only set one that is missing. */
export const repoRefusal = (item: WorkRow, repo: RepoRow | null, by: By) =>
  by.type === "human" || item.repoId === null || item.repoId === (repo?.id ?? null) ? undefined : new Error(ONLY_A_PERSON);

/**
 * What to write when a ticket goes to another repo, or to none. Null when it is there already. What was known about the
 * old repo, the verdict and the merge, is cleared, and the status stays. A ticket without a repo keeps its verdict in the
 * one it gets, unless that lists checks, which nobody asked for when it was given. Throws what repoRefusal gives.
 */
export function repoChange(db: Db, item: WorkRow, repo: RepoRow | null, by: By): RepoChange | null {
  const repoId = repo?.id ?? null;
  if (item.repoId === repoId) return null;
  const adds = (body: string) => (still: SQL) => [insertIf(db, activity, activityRow(item, by.name, "repo", body), still)];
  const refused = repoRefusal(item, repo, by);
  if (refused) throw refused;
  const noVerdict = ["built", "released"].includes(item.status) && { proof: JSON.stringify(NO_PROOF) };
  if (item.repoId === null) {
    const fields = { repoId, ...(ownChecks(repo!).length > 0 && noVerdict) };
    return { fields, set: fields, adds: adds(`Repo set to ${repo!.name}`), ends: [sessionsFollow(db, item.id)] };
  }
  const fields = {
    repoId,
    repoChangedAt: now(),
    mergedAt: null,
    mergedPr: null,
    mergedUrl: null,
    mergeActed: null,
    mergeBasis: null,
    mergeCheckedAt: null,
    ...noVerdict,
  };
  // Handoffs written within a millisecond are dated later than they were. None of those from before may look newer.
  const repoChangedAt = sql`max(${fields.repoChangedAt}, coalesce((SELECT max(created_at) FROM handoffs WHERE work_item_id = ${item.id}), 0))`;
  return { fields, set: { ...fields, repoChangedAt }, adds: adds(repo ? `Repo changed to ${repo.name}` : "Repo removed"), ends: [] };
}

/** Sets, changes or removes a ticket's repo. Returns the ticket as it is after that. */
export async function setTicketRepo(db: Db, { id, workspaceId }: WorkRow, repoId: string | null, by: By): Promise<WorkRow> {
  const repo = await repoOf(db, workspaceId, repoId);
  for (let tries = 0; tries < TRIES; tries++) {
    const found = await db.select({ item: workItems, was: asRead(id).as("as_read") }).from(workItems).where(eq(workItems.id, id)).get();
    if (!found) throw new Error("Work item not found");
    const change = repoChange(db, found.item, repo, by);
    if (!change) return found.item;
    const still = sql`${asRead(id)} IS ${found.was}`;
    const update = db.update(workItems).set({ ...change.set, updatedAt: now() }).where(and(eq(workItems.id, id), still)).returning();
    const adds = change.adds(still);
    const written = (await db.batch([...adds, update, ...change.ends] as unknown as [typeof update])) as unknown as WorkRow[][];
    const [saved] = written[adds.length];
    if (saved) return saved;
  }
  throw new Error(KEEPS_CHANGING);
}
