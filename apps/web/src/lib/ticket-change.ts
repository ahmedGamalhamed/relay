// Changing a ticket without giving it a status. A change with one is in work-status.ts.
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../db";
import { activity, boardColumns, workItems } from "../db/schema";
import { asRead, KEEPS_CHANGING, TRIES } from "./as-read";
import { firstColumn, landing, shownColumn, type Column } from "./columns";
import { activityRow } from "./handoff";
import { now } from "./ids";
import { insertIf } from "./insert-if";
import { top } from "./place";
import type { RepoRow } from "./repos";
import { ownKey, teamChange, teamToGoTo } from "./team-moves";
import { TO_BACKLOG, written, type Team } from "./teams";
import { repoChange } from "./ticket-repo";
import type { WorkRow } from "./work";
import { WorkChanged, type By, type Change, type Left } from "./work-status";

type Changes = {
  team?: Pick<Team, "id">;
  repo?: RepoRow | null; // null takes it out of its repo
  column?: Column;
  place?: number; // its place in the column it goes to, from placeFor. Without one it goes to the top, or stays in its own
  fields?: Change;
  onlyIf?: SQL; // one more condition on the ticket for writing it. When it doesn't hold, this throws WorkChanged
  also?: (still: SQL) => BatchItem<"sqlite">[]; // inserts to save with it, held to the condition they are given
};

/**
 * Saves all of this at once or nothing, and only while the ticket is as it was read, unless it is only fields. `number` is
 * the one it has in `team`, if that is given. Null, with nothing written, when `column` isn't one of the team and status it
 * has, or is gone: that is a change of status. Another place in the column it is in is no change to the ticket, so that
 * leaves updated_at and the history.
 */
export async function changeTicket(db: Db, { id }: Pick<WorkRow, "id">, { team, repo, column, place, fields, onlyIf, also }: Changes, by: By): Promise<{ status: string; number?: string; left?: Left } | null> {
  const columnIsThere = sql`EXISTS (SELECT 1 FROM board_columns WHERE id = ${column?.id ?? null})`;
  for (let tries = 0; tries < TRIES; tries++) {
    const [[found], [target], [chosen]] = await db.batch([
      db.select({ item: workItems, key: ownKey, was: asRead(id).as("as_read") }).from(workItems).where(eq(workItems.id, id)),
      teamToGoTo(db, team?.id),
      db.select({ id: boardColumns.id }).from(boardColumns).where(eq(boardColumns.id, sql`${column?.id ?? null}`)),
    ]);
    if (!found) throw new Error("Work item not found");
    if (team && !target) throw new Error("Team not found");
    const { item } = found;
    const move = target ? teamChange(db, item, found.key, target, by) : null;
    const teamId = move ? target.id : item.teamId;
    const status = move ? landing(target, item.status) : item.status;
    const number = target && written(target.key, item.number)!;
    // Before the repo, which can be refused: a change of status uses up the status check with that.
    if (column && !(chosen && column.teamId === teamId && column.status === status)) return null;
    const change = repo === undefined ? null : repoChange(db, item, repo, by);
    if (!move && !change && !column && !fields) return { status, number };

    // A title or a body doesn't depend on anything that was read.
    const onlyFields = team === undefined && repo === undefined && column === undefined;
    const holds = onlyIf && sql`EXISTS (SELECT 1 FROM work_items WHERE id = ${id} AND ${onlyIf})`;
    const still = onlyFields ? (holds ?? sql`1`) : and(sql`${asRead(id)} IS ${found.was}`, move?.holds, column && columnIsThere, holds)!;
    const adds: BatchItem<"sqlite">[] = [...(move?.adds(still) ?? []), ...(change?.adds(still) ?? [])];
    if (status !== item.status) adds.push(insertIf(db, activity, activityRow(item, by.name, "status", TO_BACKLOG), still));
    if (column) {
      const elsewhere = sql`EXISTS (SELECT 1 FROM work_items WHERE id = ${id} AND ${shownColumn} IS NOT ${column.id})`;
      adds.push(insertIf(db, activity, activityRow(item, by.name, "column", `Moved to ${column.name}`), and(still, elsewhere)!));
    }
    adds.push(...(also?.(still) ?? []));
    const inItsOwn = sql`${shownColumn} IS ${column?.id ?? null}`;
    const placeOnly = column && !move && !change && Object.values(fields ?? {}).every((value) => value === undefined);
    const update = db
      .update(workItems)
      .set({
        ...fields,
        ...change?.set,
        ...(move && { ...move.set, status, columnId: firstColumn(target.id, status) }),
        ...(column && { columnId: column.id }),
        ...((move || column) && { place: place ?? (move ? top() : sql`CASE WHEN ${inItsOwn} THEN ${workItems.place} ELSE ${top()} END`) }),
        updatedAt: placeOnly ? sql`CASE WHEN ${inItsOwn} THEN ${workItems.updatedAt} ELSE ${now()} END` : now(),
      })
      .where(and(eq(workItems.id, id), still))
      .returning({ number: workItems.number, status: workItems.status, updatedAt: workItems.updatedAt, place: workItems.place });
    const saved = (await db.batch([...adds, update, ...(change?.ends ?? [])] as unknown as [typeof update])) as unknown as Array<Awaited<typeof update>>;
    const [row] = saved[adds.length];
    if (row) return { status: row.status, number: target && written(target.key, row.number!)!, left: { updatedAt: row.updatedAt, place: row.place } };
    if (onlyIf) throw new WorkChanged("Work item changed");
  }
  throw new Error(KEEPS_CHANGING);
}
