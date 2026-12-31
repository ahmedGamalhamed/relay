// The order of the tickets in a column, the same for everyone. A smaller place is higher.
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db";
import { workItems } from "../db/schema";
import { columnOf, shownColumn, type Column } from "./columns";
import { idList, now } from "./ids";
import type { Team } from "./teams";
import type { WorkRow } from "./work";

/** The ids of the tickets that a dropped one lands between. Neither: the top. */
export type Neighbours = { after?: string; before?: string };

/** The least room between two places. Numbers the size of today's time still hold it. */
const GAP = 0.001;
/** The room between tickets that go to the top together, so that one can be dropped between two of them. */
const TOP_GAP = 1;
/** The room between places in a column that is numbered again. */
const APART = 1000;

/** The top of any column. Nothing has to be read for it, as every ticket that went there before has an earlier time. */
export const top = () => -now();

// A Worker from before places leaves it empty on a new ticket.
const placeNow = sql<number>`coalesce(${workItems.place}, -${workItems.createdAt})`;
/** The order in a column, for a query on tickets. */
export const byPlace = sql`${placeNow}, ${workItems.id}`;

/** What a list needs of a ticket to put it in order. */
export type Ordered = Pick<WorkRow, "id" | "status" | "teamId" | "columnId" | "place" | "createdAt" | "updatedAt">;
export type Order = (a: Ordered, b: Ordered) => number;

/**
 * The order of a list with Next in it, so that one cut short keeps what matters: active and blocked tickets, then Next as
 * on the board, then the rest. `teams` and `columns` are in their order, and a repo's own team goes before the others. In
 * Next, tickets go by the column they show in, then by place as byPlace has them. Those of no team in the list are last.
 */
export function workOrder(teams: Pick<Team, "id">[], columns: Column[], ownTeamId?: string | null): Order {
  const ranks = new Map(teams.map((team, i) => [team.id, team.id === ownTeamId ? -1 : i]));
  const rank = ({ teamId }: Ordered) => ranks.get(teamId ?? "") ?? teams.length;
  const next = columns.filter((column) => column.status === "next");
  const spot = (item: Ordered) => next.findIndex((column) => column.id === columnOf(item, next)?.id);
  const place = (item: Ordered) => item.place ?? -item.createdAt;
  const group = ({ status }: Ordered) => (status === "active" || status === "blocked" ? 0 : status === "next" ? 1 : 2);
  return (a, b) => {
    if (group(a) !== group(b)) return group(a) - group(b);
    if (a.status !== "next") return b.updatedAt - a.updatedAt;
    return rank(a) - rank(b) || spot(a) - spot(b) || place(a) - place(b) || (a.id < b.id ? -1 : 1);
  };
}

const teamOf = (columnId: string) => sql`(SELECT team_id FROM board_columns WHERE id = ${columnId})`;
const statusOf = (columnId: string) => sql`(SELECT status FROM board_columns WHERE id = ${columnId})`;

/** The tickets a column shows. The team and the status are there for the index. */
const inColumn = (columnId: string) =>
  sql`${workItems.teamId} = ${teamOf(columnId)} AND ${workItems.status} = ${statusOf(columnId)} AND ${shownColumn} = ${columnId}`;

/** The ids of tickets that a column shows and that aren't in it, as an older Worker moved them. Reads all of the team's with its status. */
export async function straysIn(db: Db, columnId: string): Promise<string[]> {
  const found = await db.select({ id: workItems.id }).from(workItems).where(and(sql`${workItems.columnId} IS NOT ${columnId}`, inColumn(columnId)));
  return found.map(({ id }) => id);
}

/** Numbers a column again from its smallest place up, so what goes to the top next still lands above it. */
function spreadOut(db: Db, columnId: string) {
  const placed = sql`(
    SELECT id, min(${placeNow}) OVER () + ${APART} * (ROW_NUMBER() OVER (ORDER BY ${byPlace}) - 1) AS place
    FROM work_items WHERE ${inColumn(columnId)}
  ) AS placed`;
  return db.update(workItems).set({ place: sql`placed.place` }).from(placed).where(eq(workItems.id, sql`placed.id`));
}

type Side = "above" | "below";
/**
 * The id of the ticket directly above or below another one in a column, among those that `which` picks as `near`. It is
 * looked up from the other's place, by the index on the column and the place. The plus keeps SQLite from reading the whole
 * status instead. Tickets without a place come first in that index, whatever their time is, so they are looked up apart, and
 * so are `strays`.
 */
function nextTo(side: Side, columnId: string, status: SQL | string, { id, place }: { id: SQL | string; place: SQL | number }, which: SQL = sql`1`, strays: string[] = []) {
  const [beyond, reaches, order] = side === "above" ? [sql`<`, sql`<=`, sql`DESC`] : [sql`>`, sql`>=`, sql`ASC`];
  const nearest = (among: SQL, spot: SQL) => sql`SELECT * FROM (
    SELECT near.id, ${spot} AS spot FROM work_items AS near
    WHERE ${among} AND +near.status = ${status} AND ${which} AND ${spot} ${reaches} ${place} AND (${spot} ${beyond} ${place} OR near.id ${beyond} ${id})
    ORDER BY ${spot} ${order}, near.id ${order} LIMIT 1)`;
  const its = sql`near.column_id = ${columnId}`;
  return sql<string | null>`(SELECT id FROM (
    ${nearest(its, sql`near.place`)}
    UNION ALL ${nearest(sql`${its} AND near.place IS NULL`, sql`-near.created_at`)}
    ${strays.length ? sql`UNION ALL ${nearest(sql`near.id IN ${idList(strays)}`, sql`coalesce(near.place, -near.created_at)`)}` : sql``}
  ) ORDER BY spot ${order}, id ${order} LIMIT 1)`;
}

/**
 * Places to give tickets. `holds` is for the write: the tickets that they go between are still where they were read. The
 * top needs nothing to hold. `renumbered` says that the tickets in the column got other places first.
 */
export type Spot = { places: number[]; holds?: SQL; renumbered: boolean };

/**
 * Places for `many` tickets, in their order: directly after `after` if that is still in the column, else directly before
 * `before`, else at the top. What is next to that ticket is read here, as the person may not have seen it. The tickets
 * that are `moving` don't count as next to it. A column without enough room there is numbered again first. Whoever asks for
 * several places in a column can read its `strays` once.
 */
export async function placeFor(db: Db, columnId: string, { after, before }: Neighbours, many = 1, moving: string[] = [], strays?: string[]): Promise<Spot> {
  const places = (first: number, step: number) => Array.from({ length: many }, (_, i) => first + i * step);
  const above = (limit: number) => places(Math.min(top() - (many - 1) * TOP_GAP, limit - many * TOP_GAP), TOP_GAP);
  const asked = [after, before].filter((id) => id !== undefined);
  if (!asked.length) return { places: above(Infinity), renumbered: false };

  strays ??= await straysIn(db, columnId);
  const passed = moving.filter((id) => !asked.includes(id));
  const which = sql`+near.team_id = ${teamOf(columnId)}${passed.length ? sql` AND near.id NOT IN ${idList(passed)}` : sql``}`;
  const beside = (side: Side) => nextTo(side, columnId, statusOf(columnId), { id: sql`${workItems.id}`, place: placeNow }, which, strays);
  const [upper, lower] = [alias(workItems, "upper"), alias(workItems, "lower")];
  // Each has a name of its own, as a batch gives rows by name.
  const read = db
    .select({
      id: workItems.id,
      place: placeNow.as("place_now"),
      aboveId: sql<string | null>`${upper.id}`.as("above_id"),
      above: sql<number | null>`coalesce(${upper.place}, -${upper.createdAt})`.as("above"),
      belowId: sql<string | null>`${lower.id}`.as("below_id"),
      below: sql<number | null>`coalesce(${lower.place}, -${lower.createdAt})`.as("below"),
    })
    .from(workItems)
    .leftJoin(upper, eq(upper.id, beside("above")))
    .leftJoin(lower, eq(lower.id, beside("below")))
    .where(and(inArray(workItems.id, asked), inColumn(columnId)));
  const room = (found: Awaited<typeof read>) => {
    const upper = found.find((ticket) => ticket.id === after);
    if (upper) return { from: upper.place, to: upper.below, upperId: upper.id, lowerId: upper.belowId };
    const lower = found.find((ticket) => ticket.id === before);
    return { from: lower?.above ?? null, to: lower?.place ?? null, upperId: lower?.aboveId, lowerId: lower?.id };
  };
  let between = room(await read);
  const renumbered = between.from !== null && between.to !== null && (between.to - between.from) / (many + 1) < GAP;
  if (renumbered) {
    const [, found] = await db.batch([spreadOut(db, columnId), read]);
    between = room(found);
  }
  const { from, to, upperId, lowerId } = between;
  // Above the first ticket is the top, unless that one got there in this very millisecond.
  if (from === null) return { places: above(to ?? Infinity), renumbered };
  const step = to === null ? APART : (to - from) / (many + 1);
  const isAt = (id: string, place: number) => sql`(SELECT coalesce(place, -created_at) FROM work_items WHERE id = ${id}) IS ${place}`;
  return { places: places(from + step, step), holds: and(isAt(upperId!, from), to === null ? undefined : isAt(lowerId!, to)), renumbered };
}

/** The tickets directly above and below one in the column it shows in, for a batch. */
export function neighboursOf(db: Db, item: Pick<WorkRow, "id" | "status" | "place" | "createdAt">, columnId: string) {
  const next = (side: Side) => nextTo(side, columnId, item.status, { id: item.id, place: item.place ?? -item.createdAt });
  return db.select({ after: next("above").as("above_it"), before: next("below").as("below_it") }).from(workItems).where(eq(workItems.id, item.id));
}

/**
 * Changes a ticket's place and nothing else. The place is for the column it was read in, so not once it has left that, nor
 * when `onlyIf` doesn't hold for it. Gives whether it was saved.
 */
export async function setPlace(db: Db, item: WorkRow, place: number, onlyIf?: SQL): Promise<boolean> {
  const still = and(eq(workItems.status, item.status), sql`${workItems.columnId} IS ${item.columnId}`, onlyIf);
  const saved = await db.update(workItems).set({ place }).where(and(eq(workItems.id, item.id), still)).returning({ id: workItems.id });
  return saved.length > 0;
}

/** For a query that moves many tickets: the place of each at the top of where it goes, in the order they had. `by` is where. */
export const topInOrder = (by: SQL = sql`1`) => sql<number>`${top()} - ${TOP_GAP} * (COUNT(*) OVER (PARTITION BY ${by}) -
  ROW_NUMBER() OVER (PARTITION BY ${by} ORDER BY (SELECT position FROM board_columns WHERE id = ${shownColumn}), ${byPlace}))`;

/** The tickets that `which` picks as `moving`, for a write that moves them all to the top of one column. */
export const toTop = (which: SQL) => sql`(SELECT id, ${topInOrder()} AS place FROM work_items WHERE ${which}) AS moving`;
