// One change to several tickets at once, and taking it back. Only for people signed in to the app: nothing here refuses
// for missing proof, it asks. Each ticket succeeds or fails alone.
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { OPEN_STATUSES, PRIORITIES, WORK_STATUSES, type WorkStatus } from "@relay/shared";
import type { Db } from "../db";
import { members, users, workItems } from "../db/schema";
import { TRIES } from "./as-read";
import { columnOf, columnsOf, findColumn, landing, type Column } from "./columns";
import { idList } from "./ids";
import { notifyUsers, type Notice } from "./notify";
import { neighboursOf, placeFor, setPlace, type Neighbours, type Spot } from "./place";
import { readProof } from "./proof";
import type { RepoRow } from "./repos";
import { teamsOf, ticketIds, written, type Team } from "./teams";
import { clearsWhatIsKnown, repoOf } from "./ticket-repo";
import { alsoInWorkspace, assertAllowed, findAssignee, saveChange, type WorkRow } from "./work";
import { DONE, keepsVerdict, readTasks, WorkChanged, type By, type Left, type Task } from "./work-status";

export type Change = {
  ids: string[]; // 1 to 100, ids or numbers, in the order they should end up
  columnId?: string; // or status, where a board has no team columns
  status?: WorkStatus;
  at?: Neighbours; // only with columnId, or without either to reorder. A finished column has no order, so there it says nothing
  assigneeId?: string | null;
  priority?: string;
  repoId?: string | null;
  agreed?: boolean; // the person said yes to what `asks` said
};
type Failed = { id: string; number: string; why: string };
export type Changed = {
  done: string[]; // ids
  failed: Failed[];
  asks?: { verified: string[]; repo: string[] }; // numbers. Then nothing was changed
  undo?: Undo[]; // only the tickets it is allowed for, from the top down, which is the order to send them back in
};
export type Undo = {
  id: string;
  updatedAt: number; // as the change left it, and so is `place`
  place: number | null;
  before: {
    columnId: string | null;
    at?: Neighbours; // the tickets directly above and below it. Left out when the change left it in its place
    assigneeId: string | null;
    priority: string | null;
    blockedReason?: string | null;
  };
};
type Actor = By & { userId: string };

const MOST = 100;
const NOT_FOUND = "Ticket not found";
const OTHER_TEAM = "That column belongs to another team.";
const MEANWHILE = "Someone changed it at the same moment.";
const SINCE = "Someone changed it since.";
const ONE_WAY = "This change can't be undone.";

const isOpen = (status: string) => OPEN_STATUSES.includes(status as WorkStatus);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readNeighbours(given: unknown): Neighbours | undefined {
  if (given === undefined) return;
  const wrong = !isObject(given) || [given.after, given.before].some((id) => id !== undefined && !isText(id));
  if (wrong) throw new Error("Invalid at: give the id of the ticket above it as after, or of the one below it as before");
  return { after: given.after as string | undefined, before: given.before as string | undefined };
}

/** What a request asks for, if it can be one. A ticket that is named twice counts once. */
function readChange(given: unknown): Change {
  if (!isObject(given)) throw new Error("Invalid change: say which tickets and what to change");
  const { ids, columnId, status, assigneeId, priority, repoId, agreed } = given;
  if (!Array.isArray(ids) || !ids.every(isText)) throw new Error("Invalid ids: give a list of tickets");
  const named = [...new Set(ids)];
  if (!named.length || named.length > MOST) throw new Error(`Invalid ids: give 1 to ${MOST} tickets`);
  if (columnId !== undefined && !isText(columnId)) throw new Error("Invalid columnId: it has to be a column's id");
  if (columnId !== undefined && status !== undefined) throw new Error("Invalid change: give a column or a status, not both");
  if (status !== undefined && !WORK_STATUSES.includes(status as WorkStatus)) throw new Error(`Invalid status: ${String(status)}. Use one of ${WORK_STATUSES.join(", ")}`);
  if (priority !== undefined && !PRIORITIES.includes(priority as never)) throw new Error(`Invalid priority: ${String(priority)}. Use one of ${PRIORITIES.join(", ")}`);
  for (const [name, value] of Object.entries({ assigneeId, repoId })) {
    if (value !== undefined && value !== null && typeof value !== "string") throw new Error(`Invalid ${name}: it has to be an id, or null for none`);
  }
  const at = readNeighbours(given.at);
  if (at && status !== undefined) throw new Error("Invalid at: a status has no order. Give a column");
  if ([columnId, status, at, assigneeId, priority, repoId].every((value) => value === undefined)) throw new Error("Invalid change: say what to change");
  return { ids: named, columnId, status, at, assigneeId, priority, repoId, agreed: agreed === true } as Change;
}

function readUndo(given: unknown): Undo[] {
  if (!Array.isArray(given) || !given.length || given.length > MOST) throw new Error(`Invalid undo: give 1 to ${MOST} tickets`);
  const orNull = (value: unknown) => value === null || typeof value === "string";
  const entries = given.map((entry: unknown): Undo => {
    const { id, updatedAt, place, before } = isObject(entry) ? entry : {};
    const isWhole = isText(id) && typeof updatedAt === "number" && (place === null || typeof place === "number") && isObject(before);
    if (!isWhole || ![before.columnId, before.assigneeId, before.priority, before.blockedReason ?? null].every(orNull)) {
      throw new Error("Invalid undo: send back what the change gave");
    }
    assertAllowed("priority", before.priority, PRIORITIES);
    return { id, updatedAt, place, before: { ...(before as Undo["before"]), at: readNeighbours(before.at) } };
  });
  return [...new Map(entries.reverse().map((entry) => [entry.id, entry])).values()].reverse();
}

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

/** Writes a plan while the ticket is as it was read and `holds` does. Otherwise this throws WorkChanged. */
async function carryOut(db: Db, by: By, plan: Plan, place: number | undefined, holds: SQL | undefined, read: Task | undefined): Promise<Left> {
  const { item, to, status, moves, placed, fields, assignee, repo, blockedReason } = plan;
  // Without its column, the ticket would go to another one.
  const isThere = moves && to ? sql`EXISTS (SELECT 1 FROM board_columns WHERE id = ${to.id})` : undefined;
  const asRead = and(eq(workItems.updatedAt, item.updatedAt), eq(workItems.status, item.status), isThere, holds)!;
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

/**
 * Runs `write` again while the ticket, or one next to its place, changes at the same moment. `look` reads them again first,
 * and gives why to stop, if so.
 */
async function untilSaved(write: () => Promise<Left>, look: () => Promise<string | undefined>): Promise<Left | { why: string }> {
  try {
    for (let tries = 0; tries < TRIES; tries++) {
      try {
        return await write();
      } catch (error) {
        if (!(error instanceof WorkChanged)) throw error;
      }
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

/** Changes 1 to 100 tickets. When a verdict or a merge would be lost, it says so and changes nothing, until the person agreed. */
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
  if (!change.agreed && asks.verified.length + asks.repo.length) return { done: [], failed: [], asks };

  await readNeighboursBefore(db, planned);
  const judged = planned.filter(({ plan }) => plan.status !== plan.item.status).map(({ id }) => id);
  const tasks = judged.length ? await readTasks(db, judged, by, repo) : new Map<string, Task>();

  /** Reads a ticket again that changed on the way. The change goes on unless it moved or would now lose something. */
  const lookAgain = async (entry: Planned) => {
    const { item, from } = entry.plan;
    const now = await readAgain(db, item);
    if (!now) return NOT_FOUND;
    const plan = planFor(board, now, wanted);
    if (typeof plan === "string") return plan;
    const moved = now.status !== item.status || plan.from?.id !== from?.id;
    if (moved || (!change.agreed && (losesVerified(plan) || losesRepo(plan)))) return MEANWHILE;
    entry.plan = plan;
    tasks.delete(entry.id);
  };

  for (const group of byColumn(planned)) {
    const { placed, to, status } = group[0].plan;
    let at = (isOpen(status) && change.at) || {};
    let spot: Spot | undefined;
    for (const [i, entry] of group.entries()) {
      const rest = group.slice(i).map(({ id }) => id);
      const saved = await untilSaved(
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
      if ("why" in saved) entry.why = saved.why;
      else {
        entry.left = saved;
        // For when the places of the others have to be worked out again.
        if (spot?.holds) at = { ...at, after: entry.id };
      }
    }
  }

  const changed = planned.filter((entry) => entry.left);
  try {
    await notifyUsers(db, workspaceId, noticesFor(changed, planned.length === 1, by.userId, board));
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

/**
 * Who is told what. For a single ticket it is what updateWorkItem tells. For several each person gets one notice, and a
 * person whom only one of them concerns gets that one's.
 */
function noticesFor(entries: Planned[], single: boolean, actorId: string, { teamOf }: Board): Notice[] {
  const people = new Map<string, { assigned: Planned[]; blocked: Planned[] }>();
  const about = (userId: string) => people.get(userId) ?? people.set(userId, { assigned: [], blocked: [] }).get(userId)!;
  for (const entry of entries) {
    const { fields } = entry.plan;
    if (fields.assigneeId) about(fields.assigneeId).assigned.push(entry);
  }
  for (const entry of entries) {
    const { item, status } = entry.plan;
    if (status === "blocked" && item.status !== "blocked") about(item.assigneeId || actorId).blocked.push(entry);
  }
  const one = (title: string, { plan: { item } }: Planned) => ({ title, body: item.title, href: `/app/work/${item.id}` });
  const numbers = (tickets: Planned[]) => tickets.map(({ number }) => number).join(", ");
  return [...people].flatMap(([userId, { assigned, blocked }]) => {
    if (single || assigned.length + blocked.length === 1) {
      return [...assigned.map((entry) => one("Assigned to you", entry)), ...blocked.map((entry) => one("Work blocked", entry))].map((notice) => ({ userId, ...notice }));
    }
    const many = assigned.length || blocked.length;
    const teams = new Set([...assigned, ...blocked].map(({ plan }) => teamOf(plan.item)?.key));
    const [key] = teams;
    return {
      userId,
      title: `${many} ${many === 1 ? "ticket" : "tickets"} ${assigned.length ? "assigned to you" : "blocked"}`,
      body: assigned.length ? `${numbers(assigned)}${blocked.length ? `\nBlocked: ${numbers(blocked)}` : ""}` : numbers(blocked),
      href: teams.size === 1 && key ? `/app/team/${key}` : "/app",
    };
  });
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

  const entryFor = ({ id, updatedAt, place, before }: Undo): Entry => {
    const item = board.items.get(id);
    if (!item) return { id, number: id, why: NOT_FOUND };
    const entry = { id, number: board.numberOf(item) };
    if (item.updatedAt !== updatedAt || item.place !== place) return { ...entry, why: SINCE };
    const column = board.columns.find((one) => one.id === before.columnId);
    if (before.columnId !== null && !column) return { ...entry, why: "Column not found" };
    const assignee = people.find((person) => person.id === before.assigneeId) ?? null;
    if (before.assigneeId !== item.assigneeId && before.assigneeId !== null && !assignee) return { ...entry, why: "Assignee not found" };
    const { assigneeId, priority, at, blockedReason } = before;
    const plan = planFor(board, item, { column, at, fields: { assigneeId, priority }, assignee, blockedReason: blockedReason ?? undefined });
    if (typeof plan === "string") return { ...entry, why: plan };
    return canGoBack(item, plan.status, item.status) ? { ...entry, plan, at } : { ...entry, why: ONE_WAY };
  };
  const all = undo.map(entryFor);
  const planned = all.filter(isPlanned);
  const judged = planned.filter(({ plan }) => plan.status !== plan.item.status).map(({ id }) => id);
  const tasks = judged.length ? await readTasks(db, judged, by) : new Map<string, Task>();

  // A ticket next to it that isn't back yet, or won't be, is somewhere else.
  const away = new Map(undo.flatMap(({ id, before }) => (before.at ? [[id, before.at] as const] : [])));
  for (const [i, entry] of planned.entries()) {
    const { placed, to, status } = entry.plan;
    const rest = planned.slice(i);
    const at = entry.at && isOpen(status) ? { after: backInPlace("after", entry.at, away), before: backInPlace("before", entry.at, away) } : {};
    const saved = await untilSaved(
      async () => {
        const spot = placed ? await placeFor(db, to!.id, at, 1, rest.map(({ id }) => id)) : undefined;
        if (spot?.renumbered) await readPlaces(db, rest);
        const { item } = entry.plan;
        return carryOut(db, by, entry.plan, spot?.places[0], and(sql`${workItems.place} IS ${item.place}`, spot?.holds), tasks.get(entry.id));
      },
      async () => {
        const { item } = entry.plan;
        const now = await readAgain(db, item);
        tasks.delete(entry.id);
        return now?.updatedAt === item.updatedAt && now.place === item.place ? undefined : SINCE;
      },
    );
    if ("why" in saved) entry.why = saved.why;
    else {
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
