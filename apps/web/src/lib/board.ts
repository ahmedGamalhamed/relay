// What a board gets: its columns, and of each ticket only what its card shows.
import { and, asc, count, desc, eq, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { agentName, CLOSED_STATUSES, FILTER_CHOICES, FILTER_LIMITS, OPEN_STATUSES, parseNumber, type Filter, type WorkStatus } from "@relay/shared";
import type { BoardData, Card, CardState, ClosedData } from "../app/types";
import type { Db } from "../db";
import { repos, sessions, workItems } from "../db/schema";
import { boardColumns, columnOn, type BoardColumn } from "./board-columns";
import { columnsOf } from "./columns";
import { idList } from "./ids";
import { byPlace } from "./place";
import { readProof } from "./proof";
import { findTeam, teamsOf, ticketId, written, type Team } from "./teams";
import { having, type Where } from "./work";

/** The board of a team, by its key, or of a repo, by its slug. */
export type Page = { team: string } | { repo: string };
/** One list of closed tickets: a column on a board with a shared order, and a status on the others. */
export type ClosedList = { column?: string | null; status?: string | null };

/** How many closed tickets come at a time. Their number only grows. */
export const CLOSED_AT_ONCE = 50;

const { id, number, teamId, type, title, priority, status, columnId, place, assigneeId, repoId, createdAt, updatedAt, proof, mergedPr, blockedReason } = workItems;
const cardFields = { id, number, teamId, type, title, priority, status, columnId, place, assigneeId, repoId, createdAt, updatedAt, proof, mergedPr, blockedReason };
type Row = Pick<typeof workItems.$inferSelect, keyof typeof cardFields>;
type Claim = { workItemId: string | null; agent: string; since: number };

const isClosed = (value: string) => CLOSED_STATUSES.some((one) => one === value);

/** The tickets for one page, which only the workspace that has it can open. */
async function openPage(db: Db, workspaceId: string, page: Page): Promise<{ teams: Team[]; where: Where }> {
  if ("team" in page) {
    const team = await findTeam(db, workspaceId, page.team);
    return { teams: [team], where: { teamId: team.id } };
  }
  const [teams, [repo]] = await Promise.all([
    teamsOf(db, workspaceId),
    db.select({ id: repos.id }).from(repos).where(and(eq(repos.workspaceId, workspaceId), eq(repos.slug, page.repo))),
  ]);
  if (!repo) throw new Error("Repo not found");
  return { teams, where: { repoId: repo.id } };
}

/** With one team, a board has that team's columns and order, also for a ticket that has no team yet. */
const columnsFor = async (db: Db, workspaceId: string, teams: Team[]) =>
  boardColumns(teams, teams.length === 1 ? await columnsOf(db, workspaceId, teams[0].id) : []);

const readCards = (db: Db, workspaceId: string, statuses: readonly string[], where: Where, also?: SQL) =>
  db.select(cardFields).from(workItems).where(and(having(workspaceId, statuses, where), also));

/** The latest updated first. The id settles which of two comes first, so that no page repeats or skips one. */
const latest = (db: Db, workspaceId: string, status: string, where: Where, also?: SQL) =>
  readCards(db, workspaceId, [status], where, also).orderBy(desc(workItems.updatedAt), asc(workItems.id)).limit(CLOSED_AT_ONCE);

/** The agents' claims that haven't ended, the last one last. Few are open at a time, so all of the workspace's are read. */
const readClaims = (db: Db, workspaceId: string) =>
  db
    .select({ workItemId: sessions.workItemId, agent: sessions.actorName, since: sessions.startedAt })
    .from(sessions)
    .where(and(eq(sessions.workspaceId, workspaceId), eq(sessions.status, "active"), eq(sessions.actorType, "agent")))
    .orderBy(asc(sessions.startedAt), asc(sessions.id));

/** block_work, and a person who closes a ticket, leave its claim open. So a claim comes after a reason, and says nothing on a closed one. */
function stateOf(item: Row, claim: Claim | undefined): CardState | null {
  if (item.status === "blocked") return { kind: "blocked", reason: item.blockedReason, ...(claim && { claimed: true }) };
  if (claim && !isClosed(item.status)) return { kind: "agent", agent: agentName(claim.agent), since: claim.since };
  if (item.status !== "built" && item.status !== "released") return null;
  return { kind: "proof", verdict: readProof(item.proof)?.verdict ?? "none", pr: item.mergedPr };
}

function toCards(items: Row[], teams: Team[], columns: BoardColumn[], claims: Claim[] = []): Card[] {
  const keys = new Map(teams.map((team) => [team.id, team.key]));
  const claimed = new Map(claims.map((claim) => [claim.workItemId, claim]));
  return items.map((item) => ({
    id: item.id,
    number: written(keys.get(item.teamId ?? ""), item.number),
    type: item.type,
    title: item.title,
    priority: item.priority,
    status: item.status as WorkStatus,
    columnId: columnOn(item, columns)!.id,
    place: item.place ?? -item.createdAt,
    assigneeId: item.assigneeId || null,
    repoId: item.repoId,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    state: stateOf(item, claimed.get(item.id)),
  }));
}

/** A page's columns and cards: all open tickets, and the latest closed ones. It is asked again and again, so it counts nothing. */
export async function readBoard(db: Db, workspaceId: string, page: Page): Promise<BoardData> {
  const { teams, where } = await openPage(db, workspaceId, page);
  const [columns, [open, released, dropped, claims]] = await Promise.all([
    columnsFor(db, workspaceId, teams),
    db.batch([
      readCards(db, workspaceId, OPEN_STATUSES, where).orderBy(byPlace),
      latest(db, workspaceId, "released", where),
      latest(db, workspaceId, "dropped", where),
      readClaims(db, workspaceId),
    ]),
  ]);
  return { columns, shared: teams.length === 1, cards: toCards([...open, ...released, ...dropped], teams, columns, claims) };
}

/** The column that a list of closed tickets is about. */
function closedColumn(columns: BoardColumn[], shared: boolean, list: ClosedList): BoardColumn {
  if (!shared) {
    const column = columns.find((one) => one.id === list.status && isClosed(one.status));
    if (!column) throw new Error(`Invalid status: use ${CLOSED_STATUSES.join(" or ")}`);
    return column;
  }
  const column = columns.find((one) => one.id === list.column);
  if (list.column && !column) throw new Error("Column not found");
  if (!column || !isClosed(column.status)) throw new Error("Invalid column: name one of this board's closed columns");
  return column;
}

/** The tickets of its status that columnOn finds this column for. The first one also has those whose own column isn't here. */
function shownIn(column: BoardColumn, columns: BoardColumn[]): SQL | undefined {
  const same = columns.filter(({ status }) => status === column.status);
  if (same.length === 1) return undefined;
  if (same[0] !== column) return eq(workItems.columnId, column.id);
  return sql`coalesce(${workItems.columnId}, '') NOT IN ${idList(same.slice(1).map((other) => other.id))}`;
}

// SQLite only knows the two cases of a to z.
const plainLower = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * Whether a word is in the title, in any letter case. In other alphabets that is all small, all capitals, or only the
 * first letter a capital. Not with LIKE, as D1 refuses a pattern of more than 50 bytes.
 */
function inTitle(word: string): SQL {
  const [small, capitals] = [word.toLowerCase(), word.toUpperCase()];
  const [first] = small;
  const forms = [...new Set([small, capitals, first.toUpperCase() + small.slice(first.length)].map(plainLower))];
  return or(...forms.map((form) => sql`instr(lower(${workItems.title}), ${form}) > 0`))!;
}

const wordsOf = (find: string) => [...new Set(find.trim().split(/\s+/).filter(Boolean))];

/** The tickets that a number names: "ENG-42" one, and "42" that of every team. */
async function numbered(db: Db, workspaceId: string, find: string): Promise<SQL | undefined> {
  if (/^\s*\d+\s*$/.test(find)) return eq(workItems.number, Number(find));
  const named = parseNumber(find) && (await ticketId(db, workspaceId, find));
  return named ? eq(workItems.id, named) : undefined;
}

/** The conditions of a filter for closed tickets. What a choice names can be gone by now, and then it matches nothing. */
async function matching(db: Db, workspaceId: string, { find = "", ...choices }: Filter): Promise<SQL | undefined> {
  const words = wordsOf(find);
  const oneOf = (value: SQLWrapper, chosen: string[] | undefined) => (chosen?.length ? sql`${value} IN ${idList(chosen)}` : undefined);
  // Nobody can be saved as an empty text. For the repo it also keeps SQLite from its index, which has all customers' tickets without one.
  const orNone = (column: SQLWrapper) => sql`(CASE WHEN coalesce(${column}, '') = '' THEN 'none' ELSE ${column} END)`;
  return and(
    words.length ? or(and(...words.map(inTitle)), await numbered(db, workspaceId, find)) : undefined,
    oneOf(workItems.type, choices.type),
    oneOf(workItems.priority, choices.priority),
    oneOf(orNone(workItems.assigneeId), choices.person),
    oneOf(orNone(workItems.repoId), choices.repo),
  );
}

/** The closed tickets of one list that match a filter, from the one after `skip` on, and how many match in all. */
export async function readClosed(db: Db, workspaceId: string, page: Page, list: ClosedList, filter: Filter, skip: number): Promise<ClosedData> {
  if (!Number.isSafeInteger(skip) || skip < 0) throw new Error("Invalid skip: use a whole number, 0 for the first");
  const { teams, where } = await openPage(db, workspaceId, page);
  const columns = await columnsFor(db, workspaceId, teams);
  const column = closedColumn(columns, teams.length === 1, list);
  if (filter.agent) return { cards: [], total: 0 }; // an agent is only on open tickets
  const which = and(shownIn(column, columns), await matching(db, workspaceId, filter));
  const [items, [{ many }]] = await db.batch([
    latest(db, workspaceId, column.status, where, which).offset(skip),
    db.select({ many: count() }).from(workItems).where(and(having(workspaceId, [column.status], where), which)),
  ]);
  return { cards: toCards(items, teams, columns), total: many };
}

/** The page that an address names. With a team, `repo` is one of its filters. */
export function readPage(params: URLSearchParams): Page {
  const [team, repo] = [params.get("team"), params.get("repo")];
  if (team) return { team };
  if (repo) return { repo };
  throw new Error("Invalid page: name a team or a repo");
}

/** The filter that an address holds, as Filter describes it. Refuses more than a query should be given. */
export function readFilter(params: URLSearchParams): Filter {
  const find = params.get("find") ?? "";
  const filter: Filter = { find, agent: params.get("agent") === "true" };
  if (find.length > FILTER_LIMITS.find || wordsOf(find).length > FILTER_LIMITS.words) {
    throw new Error(`Invalid find: use at most ${FILTER_LIMITS.words} words and ${FILTER_LIMITS.find} characters`);
  }
  for (const name of FILTER_CHOICES) {
    if (name === "repo" && !params.get("team")) continue; // the page itself
    const chosen = params.getAll(name).filter(Boolean);
    if (chosen.length > FILTER_LIMITS.choices) throw new Error(`Invalid ${name}: choose at most ${FILTER_LIMITS.choices}`);
    filter[name] = chosen;
  }
  return filter;
}
