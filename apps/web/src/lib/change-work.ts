// One change to several tickets at once, and taking it back. Only for people signed in to the app: nothing here refuses
// for missing proof, it asks. Each ticket succeeds or fails alone.
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { OPEN_STATUSES, type WorkStatus } from "@relay/shared";
import type { Db } from "../db";
import { activity, members, users, workItems } from "../db/schema";
import { TRIES } from "./as-read";
import { noticesFor } from "./change-notices";
import { readChange, readUndo, type Asks, type Change, type Undo } from "./change-request";
import { columnOf, columnsOf, findColumn, landing, type Column } from "./columns";
import { idList } from "./ids";
import { notifyUsers } from "./notify";
import { neighboursOf, placeFor, setPlace, straysIn, type Neighbours, type Spot } from "./place";
import { readProof } from "./proof";
import type { RepoRow } from "./repos";
import { teamsOf, ticketIds, written, type Team } from "./teams";
import { clearsWhatIsKnown, repoOf } from "./ticket-repo";
import { alsoInWorkspace, findAssignee, movedTo, saveChange, type WorkRow } from "./work";
import { DONE, keepsVerdict, readTasks, WorkChanged, type By, type Left, type Task } from "./work-status";

type Failed = { id: string; number: string; why: string };
export type Changed = {
  done: string[]; // ids
  failed: Failed[];
  asks?: Asks; // then nothing was changed
  undo?: Undo[]; // only the tickets it is allowed for, from the top down, which is the order to send them back in
};
type Actor = By & { userId: string };

const NOT_FOUND = "Ticket not found";
const OTHER_TEAM = "That column belongs to another team.";
const MEANWHILE = "Someone changed it at the same moment.";
const SINCE = "Someone changed it since.";
const ONE_WAY = "This change can't be undone.";

const isOpen = (status: string) => OPEN_STATUSES.includes(status as WorkStatus);

/** The tickets with these ids, and their workspace's teams and columns. */
async function readBoard(db: Db, workspaceId: string, ids: string[]) {
  const [items, teams, columns] = await Promise.all([
    db.select().from(workItems).where(and(inArray(workItems.id, idList(ids)), alsoInWorkspace(workspaceId))),
    teamsOf(db, workspaceId),
    columnsOf(db, workspaceId),
  ]);
  const teamOf = (item: WorkRow) => teams.find((team) => team.id === item.teamId);
  return {
    columns,
    teamOf,
    items: new Map(items.map((item) => [item.id, item])),
    numberOf: (item: WorkRow) => written(teamOf(item)?.key, item.number) ?? item.id,
  };
}
type Board = Awaited<ReturnType<typeof readBoard>>;

const readAgain = (db: Db, item: WorkRow) => db.select().from(workItems).where(eq(workItems.id, item.id)).get();

/** What a change does to one ticket, as it was read. */
type Plan = {
  item: WorkRow;
  from?: Column; // where it shows
  to?: Column;
  status: string;
  moves: boolean; // to another column
  placed: boolean; // it gets a place, in `to`
  fields: { assigneeId?: string | null; priority?: string | null };
  assignee?: { name: string } | null;
  repo?: RepoRow | null; // only when it is another one
  blockedReason?: string;
};
type Wanted = Pick<Plan, "assignee" | "blockedReason" | "fields" | "repo"> & { column?: Column; status?: string; at?: Neighbours };

/** The plan for a ticket, or why there is none. What it has already is left out. */
function planFor(board: Board, item: WorkRow, { column, status: asked, at, fields, repo, ...rest }: Wanted): Plan | string {
  const from = columnOf(item, board.columns);
  if (column && column.teamId !== item.teamId) return OTHER_TEAM;
  const wanted = column?.status ?? asked ?? item.status;
  const team: Team | undefined = board.teamOf(item);
  const status = team ? landing(team, wanted) : wanted;
  const first = () => board.columns.find((one) => one.teamId === item.teamId && one.status === status);
  const to = column?.status === status ? column : status === item.status ? from : first();
  const moves = status !== item.status || to?.id !== from?.id;
  const changed = <T>(value: T | undefined, now: T) => (value === now ? undefined : value);
  return {
    ...rest,
    item,
    from,
    to,
    status,
    moves,
    placed: to !== undefined && (moves || (at !== undefined && isOpen(status))),
    fields: { assigneeId: changed(fields.assigneeId, item.assigneeId), priority: changed(fields.priority, item.priority) },
    repo: repo === undefined || (repo?.id ?? null) === item.repoId ? undefined : repo,
  };
}

const losesVerified = ({ item, status }: Plan) =>
  DONE.includes(item.status) && !keepsVerdict(item.status, status) && readProof(item.proof)?.verdict === "verified";

/**
 * Whether going back from `to` to `from` restores what is known about proof and merges. A ticket that was built or released
 * would be judged again, and taking a merged one out of either says that the merge doesn't count.
 */
const canGoBack = (item: WorkRow, from: string, to: string) => from === to || !(DONE.includes(from) || (DONE.includes(to) && item.mergedAt !== null));

/**
 * Which of these tickets got the Verified verdict they have from this person's move, as their last change. Only then does Undo clear
 * it, and what the client says can't tell. The history's line has the time of the change it was saved with. A ticket that
 * went from Built to Released, or back, had one before.
 */
async function gotVerifiedFrom(db: Db, by: By, all: WorkRow[]): Promise<Set<string>> {
  const items = all.filter((item) => DONE.includes(item.status) && readProof(item.proof)?.verdict === "verified");
  if (!items.length) return new Set();
  const moves = await db
    .select({ workItemId: activity.workItemId, actorName: activity.actorName, body: activity.body, createdAt: activity.createdAt })
    .from(activity)
    .where(and(inArray(activity.workItemId, idList(items.map(({ id }) => id))), eq(activity.kind, "status")))
    .orderBy(desc(activity.createdAt), sql`${activity}.rowid DESC`);
  const finished = DONE.map(movedTo);
  const isIts = (item: WorkRow) => {
    const [last, before] = moves.filter(({ workItemId }) => workItemId === item.id);
    const isLast = last?.createdAt === item.updatedAt && last.actorName === by.name && last.body === movedTo(item.status);
    return isLast && item.builtBy === by.name && !(before && before.body !== last.body && finished.includes(before.body));
  };
  return new Set(items.filter(isIts).map(({ id }) => id));
}

/** Writes a plan while the ticket is as it was read and `holds` does. Otherwise this throws WorkChanged. */
async function carryOut(db: Db, by: By, plan: Plan, place: number | undefined, holds: SQL | undefined, read: Task | undefined): Promise<Left> {
  const { item, to, status, moves, placed, fields, assignee, repo, blockedReason } = plan;
  // Without its column, the ticket would go to another one.
  const isThere = moves && to ? sql`EXISTS (SELECT 1 FROM board_columns WHERE id = ${to.id})` : undefined;
  // A merge, or a repo that a claim fills in, is recorded without a new updated_at.
  const asRead = and(
    eq(workItems.updatedAt, item.updatedAt),
    eq(workItems.status, item.status),
    sql`${workItems.mergedAt} IS ${item.mergedAt}`,
    sql`${workItems.repoId} IS ${item.repoId}`,
    sql`${workItems.proof} IS ${item.proof}`,
    isThere,
    holds,
  )!;
  const isEdited = repo !== undefined || Object.values(fields).some((value) => value !== undefined);
  if (!moves && !isEdited) {
    if (place === undefined) return { updatedAt: item.updatedAt, place: item.place };
    if (!(await setPlace(db, item, place, asRead))) throw new WorkChanged("Work item changed");
    return { updatedAt: item.updatedAt, place };
  }
  const saved = await saveChange(
    db,
    item,
    { status: status === item.status ? undefined : status, column: placed ? to : undefined, place, repo, fields, assignee, blockedReason, onlyIf: asRead, read },
    by,
  );
  return saved.left!;
}

/** Why a ticket couldn't be saved, in words for people. A failure of the database quotes the query, so that goes to the log. */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/^(Invalid |Nothing was saved: )/.test(message) || /^[\w ]+ not found$/.test(message)) return message;
  console.error("Ticket not saved:", error);
  return "It couldn't be saved. Try again.";
}

/** How often one request tries again, over all its tickets. D1 allows 1,000 queries in a request, and each try takes a few. */
const TRIES_AGAIN = 50;

/**
 * Runs `write` again while the ticket, or one next to its place, changes at the same moment. `look` reads them again first,
 * and gives why to stop, if so. `again` is how many tries the request has left for that.
 */
async function untilSaved(again: { left: number }, write: () => Promise<Left>, look: () => Promise<string | undefined>): Promise<Left | { why: string }> {
  try {
    for (let tries = 0; tries < TRIES; tries++) {
      try {
        return await write();
      } catch (error) {
        if (!(error instanceof WorkChanged)) throw error;
      }
      if (again.left-- <= 0) break;
      const why = await look();
      if (why) return { why };
    }
    return { why: MEANWHILE };
  } catch (error) {
    return { why: reasonOf(error) };
  }
}

/** One ticket of a request, and what came of it. */
type Entry = { id: string; number: string; plan?: Plan; at?: Neighbours; left?: Left; why?: string };
type Planned = Entry & { plan: Plan };
const isPlanned = (entry: Entry): entry is Planned => entry.plan !== undefined;

const outcome = (entries: Entry[]) => ({
  done: entries.filter((entry) => entry.left).map(({ id }) => id),
  failed: entries.flatMap(({ id, number, why }) => (why === undefined ? [] : [{ id, number, why }])),
});

/** Changes 1 to 100 tickets. When a verdict or a merge would be lost that the person didn't agree to, it says so and changes nothing. */
export async function changeWork(db: Db, workspaceId: string, by: Actor, given: Change): Promise<Changed> {
  const change = readChange(given);
  const ids = await ticketIds(db, workspaceId, change.ids);
  const board = await readBoard(db, workspaceId, ids.filter((id) => id !== null));
  const column = change.columnId === undefined ? undefined : await findColumn(db, workspaceId, change.columnId);
  const repo = change.repoId === undefined ? undefined : await repoOf(db, workspaceId, change.repoId);
  const assignee = await findAssignee(db, workspaceId, change.assigneeId);
  const assigneeId = change.assigneeId === undefined ? undefined : change.assigneeId || null;
  const wanted: Wanted = { column, status: change.status, at: change.at, fields: { assigneeId, priority: change.priority }, assignee, repo };

  const entries = new Map<string, Entry>();
  change.ids.forEach((named, i) => {
    const item = board.items.get(ids[i] ?? "");
    if (!item) return entries.set(named, { id: named, number: named, why: NOT_FOUND });
    const plan = planFor(board, item, wanted);
    entries.set(item.id, { id: item.id, number: board.numberOf(item), ...(typeof plan === "string" ? { why: plan } : { plan }) });
  });
  const all = [...entries.values()];
  const planned = all.filter(isPlanned);

  const losesRepo = ({ item, repo }: Plan) => repo !== undefined && clearsWhatIsKnown(db, item, repo, by);
  const asks = {
    verified: planned.filter(({ plan }) => losesVerified(plan)).map(({ number }) => number),
    repo: planned.filter(({ plan }) => losesRepo(plan)).map(({ number }) => number),
  };
  const isNew = (kind: keyof Asks, number: string) => !change.agreed?.[kind].includes(number);
  if (asks.verified.some((number) => isNew("verified", number)) || asks.repo.some((number) => isNew("repo", number))) return { done: [], failed: [], asks };

  await readNeighboursBefore(db, planned);
  const judged = planned.filter(({ plan }) => plan.status !== plan.item.status).map(({ id }) => id);
  const tasks = judged.length ? await readTasks(db, judged, by, repo) : new Map<string, Task>();

  /** Reads a ticket again that changed on the way. The change goes on unless it moved or would now lose something else. */
  const lookAgain = async (entry: Planned) => {
    const { item, from } = entry.plan;
    const now = await readAgain(db, item);
    if (!now) return NOT_FOUND;
    const plan = planFor(board, now, wanted);
    if (typeof plan === "string") return plan;
    const moved = now.status !== item.status || plan.from?.id !== from?.id;
    if (moved || (losesVerified(plan) && isNew("verified", entry.number)) || (losesRepo(plan) && isNew("repo", entry.number))) return MEANWHILE;
    entry.plan = plan;
    tasks.delete(entry.id);
  };

  const again = { left: TRIES_AGAIN };
  for (const group of byColumn(planned)) {
    const { placed, to, status } = group[0].plan;
    let at = (isOpen(status) && change.at) || {};
    let spot: Spot | undefined;
    for (const [i, entry] of group.entries()) {
      const rest = group.slice(i).map(({ id }) => id);
      const saved = await untilSaved(
        again,
        async () => {
          if (placed) spot ??= await placeFor(db, to!.id, at, rest.length, rest);
          return carryOut(db, by, entry.plan, spot?.places.at(-rest.length), spot?.holds, tasks.get(entry.id));
        },
        () => {
          // The ticket next to it may be what changed. The places at the top depend on none.
          if (spot?.holds) spot = undefined;
          return lookAgain(entry);
        },
      );
      if ("why" in saved) {
        entry.why = saved.why;
        if (spot?.holds) spot = undefined; // It may be why, and the next one has to get its own chance.
      } else {
        entry.left = saved;
        // For when the places of the others have to be worked out again.
        if (spot?.holds) at = { ...at, after: entry.id };
      }
    }
  }

  const changed = planned.filter((entry) => entry.left);
  try {
    await notifyUsers(db, workspaceId, noticesFor(changed, planned.length === 1, by.userId, board.teamOf));
  } catch (error) {
    console.error("Notices not saved:", error);
  }
  const undo = undoOf(changed, board);
  return { ...outcome(all), ...(undo.length && { undo }) };
}

/** Tickets that get their places in one column, together. Those that get none go on their own. */
function byColumn(entries: Planned[]): Planned[][] {
  const groups = new Map<string, Planned[]>();
  for (const entry of entries) {
    const key = entry.plan.placed ? entry.plan.to!.id : "";
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()];
}

const allowsUndo = ({ item, from, status, moves, repo }: Plan) => repo === undefined && (!moves || from !== undefined) && canGoBack(item, item.status, status);

/** Notes which tickets are next to those that will move, for Undo. All at once, before any of them has moved. */
async function readNeighboursBefore(db: Db, entries: Planned[]) {
  const moving = entries.filter(({ plan }) => plan.placed && allowsUndo(plan));
  for (const entry of moving) entry.at = {};
  // The finished columns have no order to go back to.
  const ordered = moving.filter(({ plan }) => isOpen(plan.item.status));
  const [first, ...rest] = ordered.map(({ plan }) => neighboursOf(db, plan.item, plan.from!.id));
  if (!first) return;
  const found = await db.batch([first, ...rest]);
  ordered.forEach((entry, i) => {
    const [{ after, before }] = found[i];
    entry.at = { ...(after && { after }), ...(before && { before }) };
  });
}

function undoOf(entries: Planned[], { columns }: Board): Undo[] {
  const spot = ({ from }: Plan) => columns.findIndex((column) => column.id === from?.id);
  const place = ({ item }: Plan) => item.place ?? -item.createdAt;
  return entries
    .filter(({ plan }) => allowsUndo(plan))
    .sort(({ plan: a }, { plan: b }) => spot(a) - spot(b) || place(a) - place(b) || (a.item.id < b.item.id ? -1 : 1))
    .map(({ id, plan: { item, from }, at, left }) => ({
      id,
      ...left!,
      before: { columnId: from?.id ?? null, ...(at && { at }), assigneeId: item.assigneeId, priority: item.priority, blockedReason: item.blockedReason },
    }));
}

/** The nearest ticket on that side that is where it was, past those in `away`, which aren't back. */
function backInPlace(side: "after" | "before", at: Neighbours, away: Map<string, Neighbours>): string | undefined {
  const passed = new Set<string>();
  let id = at[side];
  while (id !== undefined && away.has(id)) {
    if (passed.has(id)) return;
    passed.add(id);
    id = away.get(id)![side];
  }
  return id;
}

/** Whether two tickets go back into one column with `lower` directly below `upper`. */
const isNextTo = (upper: Planned, lower: Planned) =>
  upper.plan.placed && lower.plan.placed && isOpen(lower.plan.status) && upper.plan.to!.id === lower.plan.to!.id && upper.at?.before === lower.id && lower.at?.after === upper.id;

/**
 * Takes a change back, for the tickets that nobody changed since. They go back one after the other, each beside the
 * tickets it was next to, and nobody is told. What came from the client is checked again here.
 */
export async function undoWork(db: Db, workspaceId: string, by: Actor, given: Undo[]): Promise<Omit<Changed, "undo" | "asks">> {
  const undo = readUndo(given);
  const board = await readBoard(db, workspaceId, undo.map(({ id }) => id));
  const people = await db
    .select({ id: users.id, name: users.name })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.workspaceId, workspaceId), inArray(users.id, idList(undo.flatMap(({ before }) => before.assigneeId ?? [])))));

  /** The plan that takes a ticket back, or why there is none. */
  const planBack = (item: WorkRow, { columnId, at, assigneeId, priority, blockedReason }: Undo["before"], verified: Set<string>) => {
    const column = board.columns.find((one) => one.id === columnId);
    if (columnId !== null && !column) return "Column not found";
    const assignee = people.find((person) => person.id === assigneeId) ?? null;
    if (assigneeId !== item.assigneeId && assigneeId !== null && !assignee) return "Assignee not found";
    const plan = planFor(board, item, { column, at, fields: { assigneeId, priority }, assignee, blockedReason: blockedReason ?? undefined });
    if (typeof plan === "string") return plan;
    const isAllowed = canGoBack(item, plan.status, item.status) && (!losesVerified(plan) || verified.has(item.id));
    return isAllowed ? plan : ONE_WAY;
  };
  const verified = await gotVerifiedFrom(db, by, [...board.items.values()]);
  const all = undo.map(({ id, updatedAt, place, before }): Entry => {
    const item = board.items.get(id);
    if (!item) return { id, number: id, why: NOT_FOUND };
    const plan = item.updatedAt === updatedAt && item.place === place ? planBack(item, before, verified) : SINCE;
    return { id, number: board.numberOf(item), ...(typeof plan === "string" ? { why: plan } : { plan, at: before.at }) };
  });
  const planned = all.filter(isPlanned);
  const judged = planned.filter(({ plan }) => plan.status !== plan.item.status).map(({ id }) => id);
  const tasks = judged.length ? await readTasks(db, judged, by) : new Map<string, Task>();

  const befores = new Map(undo.map(({ id, before }) => [id, before]));
  // A ticket next to it that isn't back yet, or won't be, is somewhere else.
  const away = new Map(undo.flatMap(({ id, before }) => (before.at ? [[id, before.at] as const] : [])));
  const strays = new Map<string, string[]>(); // By column, as finding them reads all of it.
  // Tickets that go back next to each other get their places together.
  let spot: (Spot & { from: number }) | undefined;
  const again = { left: TRIES_AGAIN };
  for (const [i, entry] of planned.entries()) {
    if (i && !isNextTo(planned[i - 1], entry)) spot = undefined;
    const rest = planned.slice(i);
    const findSpot = async (): Promise<Spot & { from: number }> => {
      const { at, plan } = entry;
      const beside = at && isOpen(plan.status) ? { after: backInPlace("after", at, away), before: backInPlace("before", at, away) } : {};
      const end = rest.findIndex((one, n) => n > 0 && !isNextTo(rest[n - 1], one));
      const to = plan.to!.id;
      if (!strays.has(to) && (beside.after || beside.before)) strays.set(to, await straysIn(db, to));
      const found = await placeFor(db, to, beside, end < 0 ? rest.length : end, rest.map(({ id }) => id), strays.get(to));
      if (found.renumbered) await readPlaces(db, rest);
      return { ...found, from: i };
    };
    const saved = await untilSaved(
      again,
      async () => {
        if (entry.plan.placed) spot ??= await findSpot();
        const holds = and(sql`${workItems.place} IS ${entry.plan.item.place}`, spot?.holds);
        return carryOut(db, by, entry.plan, spot?.places[i - spot.from], holds, tasks.get(entry.id));
      },
      async () => {
        spot = undefined;
        tasks.delete(entry.id);
        const { item } = entry.plan;
        const now = await readAgain(db, item);
        if (now?.updatedAt !== item.updatedAt || now.place !== item.place) return SINCE;
        const plan = planBack(now, befores.get(entry.id)!, await gotVerifiedFrom(db, by, [now]));
        if (typeof plan === "string") return plan;
        entry.plan = plan;
      },
    );
    if ("why" in saved) {
      entry.why = saved.why;
      spot = undefined;
    } else {
      entry.left = saved;
      away.delete(entry.id);
    }
  }
  return outcome(all);
}

/** Takes over the places that tickets got when their column was numbered again to make room for one of them. */
async function readPlaces(db: Db, entries: Planned[]) {
  const rows = await db
    .select({ id: workItems.id, place: workItems.place, updatedAt: workItems.updatedAt })
    .from(workItems)
    .where(inArray(workItems.id, idList(entries.map(({ plan }) => plan.item.id))));
  for (const { plan } of entries) {
    const row = rows.find(({ id, updatedAt }) => id === plan.item.id && updatedAt === plan.item.updatedAt);
    if (row) plan.item = { ...plan.item, place: row.place };
  }
}
