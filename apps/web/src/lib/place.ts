// The order of the tickets in a column, the same for everyone. A smaller place is higher.
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import { workItems } from "../db/schema";
import { columnOf, shownColumn, type Column } from "./columns";
import { now } from "./ids";
import type { Team } from "./teams";
import type { WorkRow } from "./work";

/** The ids of the tickets that a dropped one lands between. Neither: the top. */
export type Neighbours = { after?: string; before?: string };

/** The least room between two places. Numbers the size of today's time still hold it. */
const GAP = 0.001;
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

/** The tickets a column shows. The team and the status are there for the index. */
function inColumn(columnId: string) {
  const its = (name: SQL) => sql`(SELECT ${name} FROM board_columns WHERE id = ${columnId})`;
  return sql`${workItems.teamId} = ${its(sql`team_id`)} AND ${workItems.status} = ${its(sql`status`)} AND ${shownColumn} = ${columnId}`;
}

/** Numbers a column again from its smallest place up, so what goes to the top next still lands above it. */
function spreadOut(db: Db, columnId: string) {
  const placed = sql`(
    SELECT id, min(${placeNow}) OVER () + ${APART} * (ROW_NUMBER() OVER (ORDER BY ${byPlace}) - 1) AS place
    FROM work_items WHERE ${inColumn(columnId)}
  ) AS placed`;
  return db.update(workItems).set({ place: sql`placed.place` }).from(placed).where(eq(workItems.id, sql`placed.id`));
}

/**
 * Places for `many` tickets, in their order: directly after `after` if that is still in the column, else directly before
 * `before`, else at the top. What is next to that ticket is read here, as the person may not have seen it. A column
 * without enough room there is numbered again first.
 */
export async function placeFor(db: Db, columnId: string, { after, before }: Neighbours, many = 1): Promise<number[]> {
  const places = (first: number, step: number) => Array.from({ length: many }, (_, i) => first + i * step);
  const asked = [after, before].filter((id) => id !== undefined);
  if (!asked.length) return places(top(), GAP);

  const shown = db
    .select({
      id: workItems.id,
      place: placeNow.as("place_now"),
      above: sql<number | null>`lag(${placeNow}) OVER (ORDER BY ${byPlace})`.as("above"),
      below: sql<number | null>`lead(${placeNow}) OVER (ORDER BY ${byPlace})`.as("below"),
    })
    .from(workItems)
    .where(inColumn(columnId))
    .as("shown");
  const read = db.select().from(shown).where(inArray(shown.id, asked));
  const room = (found: Awaited<typeof read>) => {
    const upper = found.find((ticket) => ticket.id === after);
    if (upper) return { from: upper.place, to: upper.below };
    const lower = found.find((ticket) => ticket.id === before);
    return { from: lower?.above ?? null, to: lower?.place ?? null };
  };
  let { from, to } = room(await read);
  if (from !== null && to !== null && (to - from) / (many + 1) < GAP) {
    const [, found] = await db.batch([spreadOut(db, columnId), read]);
    ({ from, to } = room(found));
  }
  // Above the first ticket is the top, unless that one got there in this very millisecond.
  if (from === null) return places(to === null ? top() : Math.min(top(), to - many * GAP), GAP);
  const step = to === null ? APART : (to - from) / (many + 1);
  return places(from + step, step);
}

/** Changes a ticket's place and nothing else. The place is for the column it was read in, so not once it has left that. */
export async function setPlace(db: Db, item: WorkRow, place: number): Promise<void> {
  const still = and(eq(workItems.status, item.status), sql`${workItems.columnId} IS ${item.columnId}`);
  await db.update(workItems).set({ place }).where(and(eq(workItems.id, item.id), still));
}

/** For a query that moves many tickets: the place of each at the top of where it goes, in the order they had. `by` is where. */
export const topInOrder = (by: SQL = sql`1`) => sql<number>`${top()} + ${GAP} * (
  ROW_NUMBER() OVER (PARTITION BY ${by} ORDER BY (SELECT position FROM board_columns WHERE id = ${shownColumn}), ${byPlace}) - 1)`;

/** The tickets that `which` picks as `moving`, for a write that moves them all to the top of one column. */
export const toTop = (which: SQL) => sql`(SELECT id, ${topInOrder()} AS place FROM work_items WHERE ${which}) AS moving`;
