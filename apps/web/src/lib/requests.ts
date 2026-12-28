// The requests board: what workspaces send, vote for, take back and answer, and what each of them may see of it.
import { privateTextProblem, REQUEST_LIMITS } from "@relay/shared";
import { and, count, eq, exists, gte, inArray, isNotNull, isNull, lte, ne, notExists, or, sql } from "drizzle-orm";
import type { Db } from "../db";
import { handoffs, requestAnswers, requestReports, requests, workItems, workspaces } from "../db/schema";
import { id, inBatches, now } from "./ids";
import { boardWorkspaceId } from "./request-board";
import { matchesWords } from "./text-match";

export type RequestRow = typeof requests.$inferSelect;
export type Sender = { workspaceId: string; userId: string; agent: string | null };

const STATUSES = ["new", "open", "planned", "shipped", "declined"] as const;
export type RequestStatus = (typeof STATUSES)[number];

// The only shape of a request that crosses workspaces. It holds no sender and no example.
export type PublicRequest = { id: string; title: string; problem: string; status: RequestStatus; votes: number; voted: boolean; reason?: string };

export type YourRequest = {
  id: string;
  sent: boolean;
  hidden: boolean; // backed, and no longer published
  request: PublicRequest | null;
  sentText: { title: string; problem: string } | null;
  examples: Array<{ example: string; agent: string | null; createdAt: number }>;
  mergedInto: PublicRequest | null;
  canWithdraw: boolean;
  answered: boolean;
};

type Votes = { counted: number; uncounted: number; reports: number };

const PAGE = 20;
// A vote counts once its workspace is this old and has left this many handoffs, so empty accounts can't stuff.
const COUNTS_AFTER_DAYS = 7;
const COUNTS_AFTER_HANDOFFS = 3;
// How long after shipping a workspace is still asked whether it helped, and about how many at a time.
const ASK_FOR_DAYS = 30;
const ASK_AT_MOST = 3;

const NOT_FOUND = "Request not found";

const today = () => new Date(now()).toISOString().slice(0, 10);

export const isPublished = (row: RequestRow) => row.publishedAt !== null && (row.state === "open" || row.state === "declined");

// Every place that hands out a request asks this first.
const isVisible = (row: RequestRow, workspaceId: string) => row.workspaceId === workspaceId || isPublished(row);

export function statusOf(row: RequestRow, ticketStatus: string | null): RequestStatus {
  if (row.state === "declined") return "declined";
  if (row.state !== "open") return "new";
  if (!ticketStatus || ticketStatus === "dropped") return "open";
  return ticketStatus === "released" ? "shipped" : "planned";
}

export async function ticketStatuses(db: Db, rows: RequestRow[]): Promise<Map<string, string>> {
  const board = boardWorkspaceId();
  if (!board) return new Map();
  const ids = [...new Set(rows.flatMap((row) => row.ticketId || []))];
  const found = await Promise.all(
    inBatches(ids).map((batch) =>
      db.select({ id: workItems.id, status: workItems.status }).from(workItems).where(and(eq(workItems.workspaceId, board), inArray(workItems.id, batch))),
    ),
  );
  return new Map(found.flat().map((ticket) => [ticket.id, ticket.status]));
}

// The bar a workspace's vote has to reach. It stops at the last handoff it needs, however many there are.
const countsAsVoter = () =>
  and(
    lte(workspaces.createdAt, now() - COUNTS_AFTER_DAYS * 24 * 60 * 60 * 1000),
    sql`exists (select 1 from ${handoffs} join ${workItems} on ${workItems.id} = ${handoffs.workItemId}
      where ${workItems.workspaceId} = ${workspaces.id} limit 1 offset ${sql.raw(String(COUNTS_AFTER_HANDOFFS - 1))})`,
  );

export async function voteCounts(db: Db, workspaceId: string): Promise<boolean> {
  const found = await db.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.id, workspaceId), countsAsVoter())).get();
  return Boolean(found);
}

export async function votesFor(db: Db, requestIds: string[]): Promise<Map<string, Votes>> {
  const found = await Promise.all(
    inBatches(requestIds).map((batch) =>
      db
        .select({
          requestId: requestReports.requestId,
          voters: sql<number>`count(distinct ${requestReports.workspaceId})`,
          counted: sql<number>`count(distinct case when ${countsAsVoter()} then ${workspaces.id} end)`,
          reports: count(),
        })
        .from(requestReports)
        .leftJoin(workspaces, eq(workspaces.id, requestReports.workspaceId))
        .where(inArray(requestReports.requestId, batch))
        .groupBy(requestReports.requestId),
    ),
  );
  return new Map(found.flat().map((row) => [row.requestId, { counted: row.counted, uncounted: row.voters - row.counted, reports: row.reports }]));
}

async function backedBy(db: Db, workspaceId: string): Promise<Set<string>> {
  const rows = await db.select({ requestId: requestReports.requestId }).from(requestReports).where(eq(requestReports.workspaceId, workspaceId));
  return new Set(rows.map((row) => row.requestId));
}

// Field by field, so that a new column never reaches another customer by itself.
function toPublic(row: RequestRow, status: RequestStatus, votes: number, voted: boolean): PublicRequest {
  const shown: PublicRequest = { id: row.id, title: row.title, problem: row.problem, status, votes, voted };
  if (status === "declined") shown.reason = row.declineReason ?? "";
  return shown;
}

// The one way rows become what a workspace reads. The caller has checked that it may see each of them.
export async function present(db: Db, workspaceId: string, rows: RequestRow[]): Promise<PublicRequest[]> {
  const tickets = await ticketStatuses(db, rows);
  const votes = await votesFor(db, rows.map((row) => row.id));
  const backed = await backedBy(db, workspaceId);
  return rows.map((row) => toPublic(row, statusOf(row, tickets.get(row.ticketId ?? "") ?? null), votes.get(row.id)?.counted ?? 0, backed.has(row.id)));
}

// Trimmed, and within its length. Anything that isn't text is refused rather than turned into it.
export function plainText(field: "title" | "problem" | "example" | "note" | "reason", value: unknown): string {
  if (value !== undefined && value !== null && typeof value !== "string") throw new Error(`Invalid ${field}: send text`);
  const text = (value ?? "").trim();
  if (!text) throw new Error(`Invalid ${field}: it is empty`);
  if (text.length > REQUEST_LIMITS[field]) throw new Error(`Invalid ${field}: ${REQUEST_LIMITS[field]} characters at most`);
  return text;
}

// Text a sender wrote that others may read.
function checkedText(field: "title" | "problem" | "example" | "note", value: unknown): string {
  const text = plainText(field, value);
  const problem = privateTextProblem(text);
  if (problem) throw new Error(`Invalid ${field}: it holds ${problem}. Describe it in general terms.`);
  return text;
}

async function checkReportLimit(db: Db, workspaceId: string): Promise<void> {
  const sent = await db
    .select({ n: count() })
    .from(requestReports)
    .where(and(eq(requestReports.workspaceId, workspaceId), eq(requestReports.day, today())))
    .get();
  if ((sent?.n ?? 0) >= REQUEST_LIMITS.reportsADay) {
    throw new Error(`Invalid vote: this workspace sent ${REQUEST_LIMITS.reportsADay} reports today, the most it can. Try again tomorrow.`);
  }
}

const agentName = (sender: Sender) => sender.agent?.trim().slice(0, 80) || null;

function report(sender: Sender, requestId: string, example: string) {
  return {
    id: id("rpt"),
    requestId,
    workspaceId: sender.workspaceId,
    userId: sender.userId,
    agent: agentName(sender),
    example,
    day: today(),
    createdAt: now(),
  };
}

export async function sendRequest(db: Db, sender: Sender, input: { title: string; problem: string; example: string }): Promise<{ id: string }> {
  const title = checkedText("title", input.title);
  const problem = checkedText("problem", input.problem);
  const example = checkedText("example", input.example);

  const own = eq(requests.workspaceId, sender.workspaceId);
  const dayStart = Date.parse(today());
  const sent = await db.select({ n: count() }).from(requests).where(and(own, sql`${requests.createdAt} >= ${dayStart}`)).get();
  if ((sent?.n ?? 0) >= REQUEST_LIMITS.newADay) {
    throw new Error(`Invalid request: this workspace sent ${REQUEST_LIMITS.newADay} new ones today, the most it can. Try again tomorrow.`);
  }
  const waiting = await db.select({ n: count() }).from(requests).where(and(own, eq(requests.state, "new"))).get();
  if ((waiting?.n ?? 0) >= REQUEST_LIMITS.waiting) {
    throw new Error(`Invalid request: ${REQUEST_LIMITS.waiting} of this workspace's are waiting for review, the most there can be.`);
  }
  await checkReportLimit(db, sender.workspaceId);

  const created = now();
  const row = {
    id: id("req"),
    workspaceId: sender.workspaceId,
    userId: sender.userId,
    agent: agentName(sender),
    title,
    problem,
    originalTitle: title,
    originalProblem: problem,
    createdAt: created,
    updatedAt: created,
  };
  await db.batch([db.insert(requests).values(row), db.insert(requestReports).values(report(sender, row.id, example))]);
  return { id: row.id };
}

export const getRow = (db: Db, requestId: string) => db.select().from(requests).where(eq(requests.id, requestId)).get();

// The row an id stands for: itself, or the one it was merged into. `known` says whether the workspace could have had
// the id it gave, so that a duplicate nobody else saw doesn't lead them anywhere.
async function follow(db: Db, workspaceId: string, requestId: string) {
  const given = await getRow(db, requestId);
  if (given?.state !== "merged") return { row: given, targetId: requestId, known: true };
  const targetId = given.mergedInto ?? requestId;
  return { row: await getRow(db, targetId), targetId, known: given.workspaceId === workspaceId || given.publishedAt !== null };
}

export async function voteFor(db: Db, sender: Sender, requestId: string, example: string): Promise<{ added: boolean }> {
  const { row, known } = await follow(db, sender.workspaceId, requestId);
  if (!known || !row || row.state === "merged" || !isVisible(row, sender.workspaceId)) throw new Error(NOT_FOUND);

  const mine = and(eq(requestReports.requestId, row.id), eq(requestReports.workspaceId, sender.workspaceId));
  const reports = await db.select({ day: requestReports.day }).from(requestReports).where(mine);
  const status = statusOf(row, (await ticketStatuses(db, [row])).get(row.ticketId ?? "") ?? null);
  if (status === "declined") throw new Error(`Invalid vote: this was declined. ${row.declineReason ?? ""}`.trim());
  if (status === "shipped") {
    // Only those who asked before the change say whether it helped.
    throw new Error(
      reports.length
        ? "Invalid vote: this shipped. Say whether it helped instead."
        : "Invalid vote: this shipped. Send a new request about what is still missing.",
    );
  }
  const text = checkedText("example", example);
  // Today's report again is accepted and not stored, even with the day's limit reached.
  if (reports.some((one) => one.day === today())) return { added: false };
  await checkReportLimit(db, sender.workspaceId);
  const stored = await db.insert(requestReports).values(report(sender, row.id, text)).onConflictDoNothing().returning({ id: requestReports.id });
  return { added: stored.length > 0 };
}

// The request that holds a vote given to this id, which after a merge is another one. For after the vote was accepted.
export async function heldRequest(db: Db, workspaceId: string, requestId: string): Promise<PublicRequest> {
  const { row } = await follow(db, workspaceId, requestId);
  return (await present(db, workspaceId, [row!]))[0];
}

export async function takeBackVote(db: Db, workspaceId: string, requestId: string): Promise<void> {
  const { row, targetId, known } = await follow(db, workspaceId, requestId);
  // Both ids of a merged request: a vote that landed while it was merged stayed on the one asked about.
  const ids = [requestId, targetId];
  const [reports, answers] = await db.batch([
    db.delete(requestReports).where(and(inArray(requestReports.requestId, ids), eq(requestReports.workspaceId, workspaceId))).returning({ id: requestReports.id }),
    db.delete(requestAnswers).where(and(inArray(requestAnswers.requestId, ids), eq(requestAnswers.workspaceId, workspaceId))).returning({ id: requestAnswers.id }),
  ]);
  // A workspace can take back what it backed, published or not. With nothing to take, a hidden request isn't there.
  if (!reports.length && !answers.length && !(known && row && isVisible(row, workspaceId))) throw new Error(NOT_FOUND);
}

// Notes the first time a released ticket is seen, which is what the 30 days run from. A ticket is released by
// several paths, so this asks the tickets rather than each path having to say so.
export async function recordShipped(db: Db): Promise<void> {
  const board = boardWorkspaceId();
  if (board) await noteShipped(db, board);
}

// Not sent until it is awaited, so it can also go in a batch.
function noteShipped(db: Db, board: string) {
  // Asks each open request's ticket. The board's released tickets are many, and every customer's open_project runs this.
  const released = db
    .select({ id: workItems.id })
    .from(workItems)
    .where(and(eq(workItems.id, requests.ticketId), eq(workItems.workspaceId, board), eq(workItems.status, "released")));
  return db
    .update(requests)
    .set({ shippedAt: now() })
    .where(and(isNull(requests.shippedAt), eq(requests.state, "open"), exists(released)));
}

// Only inserts, so that a tool can do it and be labelled as only adding.
export async function answerRequest(db: Db, sender: Sender, requestId: string, input: { helped: boolean; note?: string }): Promise<void> {
  const { row, known } = await follow(db, sender.workspaceId, requestId);
  if (!known || !row || row.state === "merged" || !isVisible(row, sender.workspaceId)) throw new Error(NOT_FOUND);
  // The ticket says whether it shipped: shipped_at stays when a ticket is taken back out of Released.
  const status = statusOf(row, (await ticketStatuses(db, [row])).get(row.ticketId ?? "") ?? null);
  if (status !== "shipped") throw new Error("Invalid answer: this hasn't shipped");

  const mine = and(eq(requestReports.requestId, row.id), eq(requestReports.workspaceId, sender.workspaceId));
  const voted = await db.select({ id: requestReports.id }).from(requestReports).where(mine).limit(1).get();
  if (!voted) throw new Error("Invalid answer: this workspace didn't vote for it");

  const ANSWERED = "Invalid answer: this workspace already answered";
  const release = row.ticketId!;
  const answered = await db
    .select({ id: requestAnswers.id })
    .from(requestAnswers)
    .where(and(eq(requestAnswers.requestId, row.id), eq(requestAnswers.workspaceId, sender.workspaceId), eq(requestAnswers.ticketId, release)))
    .get();
  if (answered) throw new Error(ANSWERED);

  const { helped } = input;
  if (typeof helped !== "boolean") throw new Error("Invalid helped: send true or false");
  const given: unknown = input.note;
  const blank = given === undefined || given === null || (typeof given === "string" && !given.trim());
  if (blank && !helped) throw new Error("Invalid note: say what is still missing");

  // Another answer can land between the read above and here, and the unique index keeps only one.
  const stored = await db
    .insert(requestAnswers)
    .values({
      id: id("ans"),
      requestId: row.id,
      workspaceId: sender.workspaceId,
      ticketId: release,
      userId: sender.userId,
      agent: agentName(sender),
      helped: helped ? 1 : 0,
      note: blank ? "" : checkedText("note", given),
      createdAt: now(),
    })
    .onConflictDoNothing()
    .returning({ id: requestAnswers.id });
  if (!stored.length) throw new Error(ANSWERED);
}

export type Shipped = { id: string; title: string };

// What has shipped that this workspace voted for and hasn't said anything about.
export async function awaitingAnswer(db: Db, workspaceId: string): Promise<Shipped[]> {
  const board = boardWorkspaceId();
  return board ? unanswered(db, workspaceId, board) : [];
}

/** For a batch: what recordShipped does, then what awaitingAnswer reads. Without a board, nothing. */
export function shippedReads(db: Db, workspaceId: string) {
  const board = boardWorkspaceId();
  return board ? [noteShipped(db, board), unanswered(db, workspaceId, board)] : [];
}

// Like noteShipped, not sent until it is awaited.
function unanswered(db: Db, workspaceId: string, board: string) {
  const voted = db.select({ requestId: requestReports.requestId }).from(requestReports).where(eq(requestReports.workspaceId, workspaceId));
  const answered = db
    .select({ id: requestAnswers.id })
    .from(requestAnswers)
    .where(and(eq(requestAnswers.requestId, requests.id), eq(requestAnswers.workspaceId, workspaceId), eq(requestAnswers.ticketId, requests.ticketId)));
  return db
    .select({ id: requests.id, title: requests.title })
    .from(requests)
    // The ticket says whether it shipped, as in statusOf.
    .innerJoin(workItems, and(eq(workItems.id, requests.ticketId), eq(workItems.workspaceId, board), eq(workItems.status, "released")))
    .where(
      and(
        // What isPublished says of one that can have shipped, as SQL.
        eq(requests.state, "open"),
        isNotNull(requests.publishedAt),
        gte(requests.shippedAt, now() - ASK_FOR_DAYS * 24 * 60 * 60 * 1000),
        inArray(requests.id, voted),
        notExists(answered),
      ),
    )
    .orderBy(requests.shippedAt, requests.id)
    .limit(ASK_AT_MOST);
}

export async function withdrawRequest(db: Db, workspaceId: string, requestId: string): Promise<void> {
  // The conditions are part of the delete, so a publish that lands first keeps the request.
  const othersBacked = db
    .select({ id: requestReports.id })
    .from(requestReports)
    .where(and(eq(requestReports.requestId, requestId), ne(requestReports.workspaceId, workspaceId)));
  const gone = sql`not exists (select 1 from ${requests} where ${requests.id} = ${requestId})`;
  const [withdrawn] = await db.batch([
    db
      .delete(requests)
      .where(
        and(
          eq(requests.id, requestId),
          eq(requests.workspaceId, workspaceId),
          eq(requests.state, "new"),
          sql`${requests.publishedAt} is null`,
          notExists(othersBacked),
        ),
      )
      .returning({ id: requests.id }),
    db.delete(requestReports).where(and(eq(requestReports.requestId, requestId), gone)),
    db.delete(requestAnswers).where(and(eq(requestAnswers.requestId, requestId), gone)),
  ]);
  if (withdrawn.length) return;

  const row = await getRow(db, requestId);
  if (row?.workspaceId !== workspaceId) throw new Error(NOT_FOUND);
  const published = row.publishedAt !== null || (await othersBacked).length > 0;
  throw new Error(
    published
      ? "Invalid request: it is published, so it stays. You can take back your vote."
      : "Invalid request: only one waiting for review can be withdrawn",
  );
}

export async function listRequests(
  db: Db,
  workspaceId: string,
  opts: { query?: string; offset?: number; status?: string },
): Promise<{ requests: PublicRequest[]; more?: number }> {
  const { status } = opts;
  if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
    throw new Error("Invalid status: use new, open, planned, shipped or declined");
  }
  const query = typeof opts.query === "string" ? opts.query.trim() : "";
  const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));

  // What isVisible says, as SQL, without the merged ones.
  const rows = await db
    .select()
    .from(requests)
    .where(
      and(
        ne(requests.state, "merged"),
        or(eq(requests.workspaceId, workspaceId), and(isNotNull(requests.publishedAt), inArray(requests.state, ["open", "declined"]))),
      ),
    );
  // Declined ones only answer a query, so that whoever searches doesn't send one again.
  const matching = rows.filter((row) => (query ? matchesWords(query, `${row.title}\n${row.problem}`) : row.state !== "declined"));
  const newest = new Map(matching.map((row) => [row.id, row.createdAt]));
  const found = (await present(db, workspaceId, matching))
    .filter((request) => !status || request.status === status)
    .sort((a, b) => b.votes - a.votes || newest.get(b.id)! - newest.get(a.id)! || a.id.localeCompare(b.id));
  const more = found.length - offset - PAGE;
  return { requests: found.slice(offset, offset + PAGE), ...(more > 0 && { more }) };
}

async function rowsById(db: Db, ids: string[]): Promise<Map<string, RequestRow>> {
  const found = await Promise.all(inBatches(ids).map((batch) => db.select().from(requests).where(inArray(requests.id, batch))));
  return new Map(found.flat().map((row) => [row.id, row]));
}

export async function listYours(db: Db, workspaceId: string): Promise<YourRequest[]> {
  const sent = await db.select().from(requests).where(eq(requests.workspaceId, workspaceId));
  const reports = await db.select().from(requestReports).where(eq(requestReports.workspaceId, workspaceId));
  const answers = await db.select().from(requestAnswers).where(eq(requestAnswers.workspaceId, workspaceId));

  // A report can point to a request that is gone.
  const rows = await rowsById(db, [...new Set(reports.map((one) => one.requestId))]);
  for (const row of sent) rows.set(row.id, row);
  const mine = [...rows.values()].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  const targets = await rowsById(db, [...new Set(mine.flatMap((row) => (row.state === "merged" && row.mergedInto) || []))]);

  const shown = [...mine, ...targets.values()].filter((row) => row.state !== "merged" && isVisible(row, workspaceId));
  const requestOf = new Map((await present(db, workspaceId, shown)).map((request) => [request.id, request]));

  const waiting = sent.filter((row) => row.state === "new").map((row) => row.id);
  const others = await Promise.all(
    inBatches(waiting).map((batch) =>
      db
        .select({ requestId: requestReports.requestId })
        .from(requestReports)
        .where(and(inArray(requestReports.requestId, batch), ne(requestReports.workspaceId, workspaceId))),
    ),
  );
  const backedByOthers = new Set(others.flat().map((one) => one.requestId));

  return mine.map((row) => {
    const own = row.workspaceId === workspaceId;
    return {
      id: row.id,
      sent: own,
      hidden: !own && !isPublished(row),
      request: requestOf.get(row.id) ?? null,
      sentText: own ? { title: row.originalTitle, problem: row.originalProblem } : null,
      examples: reports
        .filter((one) => one.requestId === row.id)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((one) => ({ example: one.example, agent: one.agent, createdAt: one.createdAt })),
      mergedInto: (row.state === "merged" && requestOf.get(row.mergedInto ?? "")) || null,
      canWithdraw: own && row.state === "new" && row.publishedAt === null && !backedByOthers.has(row.id),
      answered: answers.some((one) => one.requestId === row.id && one.ticketId === row.ticketId),
    };
  });
}
