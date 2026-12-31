// When to ask GitHub about merges, whose access to use, and what a merge does to a ticket.
// Whenever something is unclear nothing moves: a wrong move marks unfinished work as finished or released.
import { env } from "cloudflare:workers";
import { DrizzleQueryError, and, asc, eq, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import { checkpoints, handoffs, members, repos, sessions, users, workItems } from "../db/schema";
import { GithubError } from "./github";
import { findMerges, isSpent, type Budget, type Candidate, type Merge } from "./github-merges";
import { withGithubToken } from "./github-token";
import { parseGithubRepo } from "./github-url";
import { inBatches, now, parseJsonArray } from "./ids";
import { hostedBillingEnabled } from "./paddle";
import type { RepoRow } from "./repos";
import { repoOfWork } from "./ticket-repo";
import { asAdded, updateWorkItem, type WorkRow } from "./work";
import { WorkChanged, type By } from "./work-status";

const TURN = 2 * 60_000;
// For one page view, all repos together. Free Workers allow 50, and renewing access tokens takes some too.
const REQUESTS = 40;
// Also for all of them. Workers stop 30 seconds after the reply, and the last request and saving take time too.
const TIME = 15_000;
// The most that one ticket can take, with the repo itself. A repo started with less could use up its turn every
// time and never get an answer.
const ONE_TICKET = 4;
const OTHER_MEMBERS = 2;
// Someone else's access may still work after these.
const REFUSED = [401, 403, 404];
const RATE_LIMITED = 429;

type Move = "built" | "released";
type Ticket = Candidate & {
  row: WorkRow;
  /** Null when nobody has said what is left: there is no handoff, or the latest was written without an agent's words. */
  remaining: string[] | null;
  // What tells that someone touched the ticket while GitHub was being asked.
  holder: string | null;
  handoffId: string | null;
  checkpoint: { sessionId: string; at: number } | null;
};

/** Where a merge moves a ticket, or null to leave it. `acted` is where this same merge moved it before. */
export function mergeMove(input: {
  status: string;
  acted: Move | null;
  held: boolean;
  todosLeft: number;
  remaining: string[] | null;
  releases: "yes" | "no" | null;
}): Move | null {
  const { status, acted, held, todosLeft, remaining, releases } = input;
  if (held || acted === "released") return null;
  if (status === "built") return releases === "yes" ? "released" : null;
  if (status !== "active" || acted) return null;
  // No handoff means nobody said the work is done.
  if (todosLeft > 0 || !remaining || remaining.length) return null;
  return releases === "yes" ? "released" : "built";
}

/**
 * Finds merges for these repos and moves their tickets. Never throws. GitHub is asked at most every 2 minutes per
 * repo: "at once" only skips the wait for merges already on record, so answering again and again can't press GitHub.
 */
export async function checkMerges(db: Db, workspaceId: string, userId: string, repoIds: string[], when?: "at once"): Promise<void> {
  const budget = { left: REQUESTS, until: now() + TIME };
  try {
    const due = (await db.select().from(repos).where(eq(repos.workspaceId, workspaceId)))
      .filter((repo) => repoIds.includes(repo.id) && parseGithubRepo(repo.repoUrl))
      .filter((repo) => when === "at once" || (repo.mergesCheckedAt ?? 0) <= now() - TURN)
      .sort((a, b) => (a.mergesCheckedAt ?? 0) - (b.mergesCheckedAt ?? 0));
    const tickets = await readTickets(db, workspaceId, due.map((repo) => repo.id));
    for (const repo of due) {
      const inRepo = tickets.filter((ticket) => ticket.row.repoId === repo.id);
      if (!inRepo.length) continue;
      const withWork = inRepo.filter((ticket) => ticket.branch || ticket.commit);
      if (withWork.length && (budget.left < ONE_TICKET || isSpent(budget))) return;
      await checkRepo(db, repo, withWork, userId, budget).catch((error) => logFailure(repo.id, error));
    }
  } catch (error) {
    logFailure(workspaceId, error);
  }
}

function logFailure(where: string, error: unknown) {
  // A failed query's own message lists its values, and a GitHub token can be one of them.
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  console.error(`Merge check failed for ${where}: ${cause instanceof Error ? cause.message : "unknown error"}`);
}

/**
 * The repos' active and built tickets with their branch or commit, if any, the longest unchecked first. Only work done in the repo
 * a ticket has now counts, or a branch of the same name could move a ticket that came from another repo.
 */
async function readTickets(db: Db, workspaceId: string, repoIds: string[]): Promise<Ticket[]> {
  const batches = inBatches(repoIds);
  const candidates = (
    await Promise.all(batches.map((ids) => db.select().from(workItems).where(and(inArray(workItems.repoId, ids), inArray(workItems.status, ["active", "built"]))).orderBy(asAdded)))
  ).flat();
  if (!candidates.length) return [];

  const handedOff = Promise.all(
    batches.map((ids) =>
      db
        .select({
          id: handoffs.id,
          workItemId: handoffs.workItemId,
          ticketRepoId: workItems.repoId,
          repoChangedAt: workItems.repoChangedAt,
          // Named apart from the handoff's id and the ticket's repo.
          sessionId: sql<string | null>`${sessions.id}`.as("claim_id"),
          sessionRepoId: sql<string | null>`${sessions.repoId}`.as("claim_repo"),
          // Whether the ticket's last session by then was in another repo. That only matters once its repo has changed.
          elsewhere: sql<number | null>`CASE WHEN ${workItems.repoChangedAt} IS NOT NULL THEN (SELECT last.project_id IS NOT ${workItems.repoId}
            FROM sessions last WHERE last.work_item_id = ${workItems.id} AND last.started_at <= ${handoffs.createdAt} ORDER BY last.started_at DESC, last.rowid DESC LIMIT 1) END`.as("elsewhere"),
          branch: handoffs.gitBranch,
          commit: handoffs.gitCommit,
          remaining: handoffs.remaining,
          automatic: handoffs.automatic,
          at: handoffs.createdAt,
        })
        .from(handoffs)
        .innerJoin(workItems, eq(workItems.id, handoffs.workItemId))
        .leftJoin(sessions, eq(sessions.id, handoffs.sessionId))
        .where(inArray(workItems.repoId, ids))
        .orderBy(asc(handoffs.createdAt), sql`${handoffs}.rowid`),
    ),
  );
  const committed = db
    .select({
      sessionId: checkpoints.sessionId,
      workItemId: sessions.workItemId,
      repoId: sessions.repoId,
      branch: checkpoints.gitBranch,
      commit: checkpoints.gitCommit,
      at: checkpoints.updatedAt,
    })
    .from(sessions)
    .innerJoin(checkpoints, eq(checkpoints.sessionId, sessions.id))
    .where(eq(sessions.workspaceId, workspaceId))
    .orderBy(asc(checkpoints.updatedAt));
  const holding = db
    .select({ id: sessions.id, workItemId: sessions.workItemId })
    .from(sessions)
    .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active")))
    .orderBy(asc(sessions.startedAt), sql`${sessions}.rowid`);
  const [allHandoffs, checkpointRows, sessionRows] = await Promise.all([handedOff.then((found) => found.flat()), committed, holding]);
  // `repoId` is the repo that the work was done in.
  const handoffRows = allHandoffs.map(({ ticketRepoId, repoChangedAt, sessionId, sessionRepoId, elsewhere, ...one }) => ({
    ...one,
    repoId: repoOfWork({ repoId: ticketRepoId, repoChangedAt }, sessionId ? { repoId: sessionRepoId } : undefined, one.at, Boolean(elsewhere)),
  }));
  const repoOfTicket = new Map(candidates.map((row) => [row.id, row.repoId]));
  const counts = (one: { workItemId: string | null; repoId?: string | null }) => one.repoId === repoOfTicket.get(one.workItemId ?? "");

  // Oldest first, so the latest one of each ticket stays.
  const newestHandoffs = new Map(handoffRows.map((one) => [one.workItemId, one.id]));
  const latestHandoffs = new Map(handoffRows.filter(counts).map((one) => [one.workItemId, one]));
  // A session with no commit of its own doesn't change which work the ticket is about, whoever wrote its handoff.
  const latestGit = new Map(handoffRows.filter((one) => counts(one) && (one.branch || one.commit)).map((one) => [one.workItemId, one]));
  const latestCheckpoints = new Map(checkpointRows.filter(counts).map((one) => [one.workItemId, one]));
  const holders = new Map(sessionRows.map((one) => [one.workItemId, one.id]));
  const work = [...handoffRows, ...checkpointRows];

  return candidates
    .map((row) => {
      const handoff = latestHandoffs.get(row.id);
      const checkpoint = latestCheckpoints.get(row.id);
      // Commits after the handoff are later work, and an older merge mustn't cover them.
      const named = latestGit.get(row.id);
      const latest = checkpoint && checkpoint.at > (named?.at ?? 0) ? checkpoint : named;
      const branch = latest?.branch || null;
      return {
        id: row.id,
        status: row.status as Candidate["status"],
        branch,
        commit: latest?.commit || null,
        createdAt: row.createdAt,
        // A merge from before the last words about the ticket needs proof that it was of this work.
        handoffAt: latest ? Math.max(latest.at, handoff && !handoff.automatic ? handoff.at : 0) : null,
        shared: work.some((one) => one.branch === branch && one.repoId === row.repoId && one.workItemId !== row.id),
        row,
        remaining: handoff && !handoff.automatic ? parseJsonArray(handoff.remaining) : null,
        holder: holders.get(row.id) ?? null,
        handoffId: newestHandoffs.get(row.id) ?? null,
        checkpoint: checkpoint ?? null,
      };
    })
    .sort((a, b) => (a.row.mergeCheckedAt ?? 0) - (b.row.mergeCheckedAt ?? 0));
}

async function checkRepo(db: Db, before: RepoRow, tickets: Ticket[], userId: string, budget: Budget) {
  const recorded = new Map<string, Merge>();
  for (const ticket of tickets) {
    const merge = recordedMerge(ticket, before);
    if (merge) recorded.set(ticket.id, merge);
  }
  const moving = tickets.filter((ticket) => recorded.has(ticket.id) && moveOf(ticket, ticket.row.mergeActed, before));
  await save(db, before, moving, recorded, userId);

  // Also with nothing to ask, or every page refresh would read these tickets again.
  const repo = await takeTurn(db, before.id);
  if (!repo) return;
  // Only an answer clears the problem, so while there is one, merges on record are asked about too.
  const asked = tickets.filter((ticket) => (repo.mergesProblem ? !moving.includes(ticket) : !recorded.has(ticket.id)));
  if (!asked.length) return;
  const end = { mergesCheckedAt: repo.mergesCheckedAt, mergesProblem: repo.mergesProblem };
  const { left } = budget;
  try {
    const { merges, answered, stopped, refused } = await askGithub(db, repo, asked, userId, budget);
    await save(db, repo, answered, merges, userId);
    if (!answered.length && refused) end.mergesProblem = "no_access";
    else if (answered.length && stopped !== RATE_LIMITED) end.mergesProblem = null;
    if (stopped !== null && !REFUSED.includes(stopped)) throw new GithubError(stopped);
  } finally {
    // The time ran out before the first request, so the turn is given back.
    if (budget.left === left && isSpent(budget)) end.mergesCheckedAt = before.mergesCheckedAt;
    // Only while the turn is still this check's: another repo starts a new one.
    await db.update(repos).set(end).where(and(eq(repos.id, repo.id), eq(repos.mergesCheckedAt, repo.mergesCheckedAt!)));
  }
}

/** One statement, so of two pages opened at the same moment only one gets the turn. */
async function takeTurn(db: Db, repoId: string) {
  const at = now();
  const free = or(isNull(repos.mergesCheckedAt), lte(repos.mergesCheckedAt, at - TURN));
  return db.update(repos).set({ mergesCheckedAt: at }).where(and(eq(repos.id, repoId), free)).returning().get();
}

/**
 * Tries one access after the other until every ticket is answered. `stopped` is the status that ended the last try, and
 * `refused` says that nobody's access works.
 */
async function askGithub(db: Db, repo: RepoRow, tickets: Ticket[], userId: string, budget: Budget) {
  const merges = new Map<string, Merge>();
  const answered: Ticket[] = [];
  let left = tickets;
  let stopped: number | null = null;
  let refused = false;
  const linked = await linkedMembers(db, repo.workspaceId, userId);
  for (const accessOf of [...linked, null]) {
    if (isSpent(budget)) {
      // Not refused: the ones not tried may have worked.
      stopped = null;
      refused = false;
      break;
    }
    const reply = await askAs(db, accessOf, (token) => findMerges(repo.repoUrl!, left, token, budget));
    for (const [id, merge] of reply.merges) merges.set(id, merge);
    answered.push(...left.filter((ticket) => reply.checked.includes(ticket.id)));
    left = left.filter((ticket) => !reply.checked.includes(ticket.id));
    stopped = reply.stopped;
    refused = stopped !== null && REFUSED.includes(stopped);
    if (stopped === RATE_LIMITED) {
      // The other repos of this page view aren't asked about either.
      budget.left = 0;
      // Without a token, Workers share a small limit. That try only comes after every member was refused, which is enough.
      refused = accessOf === null && linked.length > 0 && !serverToken();
    }
    if (stopped === null || !REFUSED.includes(stopped)) break;
  }
  return { merges, answered, stopped, refused };
}

type Reply = Awaited<ReturnType<typeof findMerges>>;

const serverToken = () => (hostedBillingEnabled() ? null : env.GITHUB_TOKEN || null);

/** Asks with this member's access. Without a member: with GITHUB_TOKEN when self-hosted, else as anyone could. */
async function askAs(db: Db, userId: string | null, ask: (token: string | null) => Promise<Reply>): Promise<Reply> {
  const nothing = (stopped: number): Reply => ({ merges: new Map(), checked: [], stopped });
  try {
    const reply = userId ? await withGithubToken(db, userId, ask) : await ask(serverToken());
    return "signInRequired" in reply ? nothing(401) : reply;
  } catch (error) {
    if (error instanceof GithubError) return nothing(error.status);
    throw error;
  }
}

/** Who is in the workspace now and linked GitHub: the viewer first, then up to two others. */
async function linkedMembers(db: Db, workspaceId: string, viewerId: string) {
  const linked = await db
    .select({ id: users.id })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.workspaceId, workspaceId), isNotNull(users.githubAccessToken)))
    .orderBy(asc(members.createdAt));
  const ids = linked.map((member) => member.id);
  return [...ids.filter((id) => id === viewerId), ...ids.filter((id) => id !== viewerId).slice(0, OTHER_MEMBERS)];
}

/** What findMerges judges a ticket's merge by, apart from GitHub's side. */
const basisOf = (ticket: Ticket, repo: RepoRow) =>
  JSON.stringify([repo.repoUrl, ticket.branch, ticket.commit, ticket.handoffAt, ticket.shared]);

/** The ticket's merge on record, unless GitHub has to be asked. */
function recordedMerge(ticket: Ticket, repo: RepoRow): Merge | null {
  const { mergedAt, mergedPr, mergedUrl, mergeActed, mergeBasis } = ticket.row;
  if (mergedAt === null || !mergedUrl || mergeBasis !== basisOf(ticket, repo)) return null;
  // Someone took the ticket back, so only a newer merge can move it.
  if (mergeActed && mergeActed !== ticket.status) return null;
  return { at: mergedAt, pr: mergedPr, url: mergedUrl };
}

const moveOf = (ticket: Ticket, acted: string | null, repo: RepoRow) =>
  mergeMove({
    status: ticket.status,
    acted: acted as Move | null,
    held: ticket.holder !== null,
    todosLeft: 0, // Tickets have no todo lists yet.
    remaining: ticket.remaining,
    releases: repo.mergeReleases as "yes" | "no" | null,
  });

async function save(db: Db, repo: RepoRow, tickets: Ticket[], merges: Map<string, Merge>, userId: string) {
  const staying = [];
  for (const ticket of tickets) {
    const merge = merges.get(ticket.id);
    const fields = mergeFields(ticket.row, merge, basisOf(ticket, repo));
    const to = merge && moveOf(ticket, fields.mergeActed, repo);
    const onlyIf = unchanged(ticket, repo);
    if (!to) {
      staying.push(db.update(workItems).set(fields).where(and(eq(workItems.id, ticket.id), onlyIf)));
      continue;
    }
    const actor: By & { userId: string } = { type: "merge", userId, name: merge.pr ? `Merge of PR ${merge.pr}` : "Merge to main", pr: merge.pr, head: merge.head };
    try {
      await updateWorkItem(db, repo.workspaceId, ticket.id, actor, { status: to }, { fields: { ...fields, mergeActed: to }, onlyIf });
    } catch (error) {
      if (!(error instanceof WorkChanged)) throw error;
    }
  }
  const [first, ...rest] = staying;
  if (first) await db.batch([first, ...rest]);
}

function mergeFields(row: WorkRow, merge: Merge | undefined, mergeBasis: string) {
  const { mergedAt, mergedPr, mergedUrl, mergeActed } = row;
  const mergeCheckedAt = now();
  // A merge that moved the ticket stays recorded. Forgotten, it would look new and move the ticket again. Its basis
  // stays too: judged by the new one, it doesn't count.
  if (!merge && mergeActed) return { mergedAt, mergedPr, mergedUrl, mergeActed, mergeBasis: row.mergeBasis, mergeCheckedAt };
  if (!merge) return { mergedAt: null, mergedPr: null, mergedUrl: null, mergeActed: null, mergeBasis: null, mergeCheckedAt };
  // Merged before someone took the ticket back, so that decision was about this one too. A commit's date doesn't say
  // when it reached main.
  const decided = merge.pr !== null && merge.at <= Number(row.mergeBasis);
  return { mergedAt: merge.at, mergedPr: merge.pr, mergedUrl: merge.url, mergeActed: decided || isSame(row, merge) ? mergeActed : null, mergeBasis, mergeCheckedAt };
}

/** Not by the whole URL, which changes when the repo is renamed. */
function isSame(row: WorkRow, merge: Merge) {
  if (merge.pr !== null) return merge.pr === row.mergedPr && merge.at === row.mergedAt;
  const commit = (url: string | null) => url?.split("/").pop();
  return commit(merge.url) === commit(row.mergedUrl);
}

/**
 * GitHub takes seconds to answer, so this goes into the write itself: the ticket and what its repo says about
 * merges are still as they were read. Otherwise the ticket is left for the next check.
 */
function unchanged(ticket: Ticket, repo: RepoRow) {
  const holder = sql`(select ${sessions.id} from ${sessions} where ${sessions.workspaceId} = ${workItems.workspaceId}
    and ${sessions.status} = 'active' and ${sessions.workItemId} = ${workItems.id} order by ${sessions.startedAt} desc, ${sessions}.rowid desc limit 1)`;
  const handoff = sql`(select ${handoffs.id} from ${handoffs} where ${handoffs.workItemId} = ${workItems.id}
    order by ${handoffs.createdAt} desc, ${handoffs}.rowid desc limit 1)`;
  // Commits in a session that has none yet show in the holder.
  const checkpoint = sql`(select ${checkpoints.updatedAt} from ${checkpoints} where ${checkpoints.sessionId} = ${ticket.checkpoint?.sessionId ?? null})`;
  const inRepo = sql`from ${repos} where ${repos.id} = ${workItems.repoId}`;
  return and(
    eq(workItems.status, ticket.status),
    eq(workItems.repoId, repo.id),
    sql`${workItems.repoChangedAt} is ${ticket.row.repoChangedAt}`,
    sql`${workItems.mergeActed} is ${ticket.row.mergeActed}`,
    sql`${workItems.mergedUrl} is ${ticket.row.mergedUrl}`,
    sql`${holder} is ${ticket.holder}`,
    sql`${handoff} is ${ticket.handoffId}`,
    sql`${checkpoint} is ${ticket.checkpoint?.at ?? null}`,
    sql`(select ${repos.repoUrl} ${inRepo}) is ${repo.repoUrl}`,
    sql`(select ${repos.mergeReleases} ${inRepo}) is ${repo.mergeReleases}`,
  );
}
