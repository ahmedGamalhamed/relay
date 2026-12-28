// Teams, and the numbers their tickets go by, such as ENG-42.
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { COLUMN_NAMES, parseNumber, suggestKey, TEAM_KEY, WORK_STATUSES } from "@relay/shared";
import type { Db } from "../db";
import { activity, boardColumns, formerNumbers, members, repos, teamKeys, teamMembers, teams, workItems, workspaces } from "../db/schema";
import { columnFor, firstColumn, landingIn } from "./columns";
import { id, inBatches, now } from "./ids";
import { insertIf } from "./insert-if";
import { top, toTop } from "./place";
import { isConflict } from "./repo-conflict";
import { assertFlag, assertPlace, isLive, putAt, readName } from "./team-rows";

export type Team = { id: string; name: string; key: string; triage: boolean; shipsCode: boolean; position: number };
type NewTeam = Pick<Team, "id" | "name" | "key" | "shipsCode" | "position"> & { workspaceId: string; createdAt: number };
type Workspace = Pick<typeof workspaces.$inferSelect, "id" | "name" | "slug" | "createdAt">;

/** Puts someone in a team. It can also go in a batch. */
export const joinTeam = (db: Db, workspaceId: string, teamId: string, userId: string) =>
  db.insert(teamMembers).values({ workspaceId, teamId, userId }).onConflictDoNothing();

export async function leaveTeam(db: Db, workspaceId: string, teamId: string, userId: string): Promise<void> {
  const inIt = and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId), eq(teamMembers.workspaceId, workspaceId));
  await db.delete(teamMembers).where(inIt);
}

function teamWrites(db: Db, { id: teamId, workspaceId, name, key, shipsCode, position, createdAt }: NewTeam, memberIds: string[]) {
  const columns = WORK_STATUSES.map((status, position) => ({
    id: `col_${teamId}_${status}`,
    workspaceId,
    teamId,
    name: status === "released" && !shipsCode ? "Done" : COLUMN_NAMES[status],
    status,
    position,
    hidden: !shipsCode && (status === "blocked" || status === "built"),
  }));
  return {
    team: db.insert(teams).values({ id: teamId, workspaceId, name, shipsCode, position, createdAt }),
    key: db.insert(teamKeys).values({ workspaceId, teamId, key, current: true }),
    columns: db.insert(boardColumns).values(columns),
    members: memberIds.map((userId) => joinTeam(db, workspaceId, teamId, userId)),
  };
}

/**
 * What makes a workspace's first team, for one batch. PLACE_WORK in migrate.ts makes the same team, with the same ids, so
 * whoever comes second changes nothing. The key comes from the slug, as it does there.
 */
export function firstTeamWrites(db: Db, { id: workspaceId, name, slug, createdAt }: Workspace, memberIds: string[]) {
  const key = suggestKey(slug === "workspace" ? "" : slug.replace(/-workspace$/, ""), []);
  const first = teamWrites(db, { id: `team_${workspaceId}`, workspaceId, name, key, shipsCode: true, position: 0, createdAt }, memberIds);
  return [first.team.onConflictDoNothing(), first.key.onConflictDoNothing(), first.columns.onConflictDoNothing(), ...first.members] as const;
}

/** Leaves the keys that teams had before. The index for it needs a plain 1, not a bound value. */
const isCurrent = sql`${teamKeys.current} = 1`;

/** As teamsOf, for a batch: it is only a read, so a workspace without teams gets none. */
export const readTeams = (db: Db, workspaceId: string) =>
  db
    .select({ id: teams.id, name: teams.name, key: teamKeys.key, triage: teams.triage, shipsCode: teams.shipsCode, position: teams.position })
    .from(teams)
    .innerJoin(teamKeys, and(eq(teamKeys.teamId, teams.id), eq(teamKeys.workspaceId, workspaceId), isCurrent))
    .where(and(eq(teams.workspaceId, workspaceId), isLive))
    .orderBy(asc(teams.position), asc(teams.id));

/** A workspace's teams in their order, without the deleted ones. One that a Worker from before teams made gets its first team here. */
export async function teamsOf(db: Db, workspaceId: string): Promise<Team[]> {
  const found = await readTeams(db, workspaceId);
  if (found.length) return found;
  const [[workspace], people] = await db.batch([
    db.select().from(workspaces).where(eq(workspaces.id, workspaceId)),
    db.select({ userId: members.userId }).from(members).where(eq(members.workspaceId, workspaceId)),
  ]);
  if (!workspace) throw new Error("Workspace not found");
  await db.batch(firstTeamWrites(db, workspace, people.map((person) => person.userId)));
  return readTeams(db, workspaceId);
}

const NOT_FOUND = "Team not found";

async function byKey(db: Db, workspaceId: string, found: Team[], given: string): Promise<Team | undefined> {
  const key = given.trim().toUpperCase();
  const named = found.find((team) => team.key === key || team.id === given.trim());
  if (named) return named;
  const former = await db.select({ teamId: teamKeys.teamId }).from(teamKeys).where(and(eq(teamKeys.workspaceId, workspaceId), eq(teamKeys.key, key))).get();
  return found.find((one) => one.id === former?.teamId);
}

/** The team with this id, or this key in any case. A key it had before finds it too, so old addresses keep opening. */
export async function findTeam(db: Db, workspaceId: string, given: string): Promise<Team> {
  const team = await byKey(db, workspaceId, await teamsOf(db, workspaceId), given);
  if (!team) throw new Error(NOT_FOUND);
  return team;
}

const LISTED = 20;

/** For whoever named no team, or one that isn't there: the teams to choose from. */
export function whichTeam(found: Team[]): Error {
  const more = found.length - LISTED;
  const listed = found.slice(0, LISTED).map(({ key, name }) => `${key} (${name})`).join(", ");
  return new Error(`Invalid team: this workspace has ${listed}${more > 0 ? ` and ${more} more` : ""}. Say which one.`);
}

/** As findTeam, but it also takes the team's name, unless two teams have it. */
export async function teamNamed(db: Db, workspaceId: string, given: string, found?: Team[]): Promise<Team> {
  found ??= await teamsOf(db, workspaceId);
  const team = await byKey(db, workspaceId, found, given);
  if (team) return team;
  const called = found.filter(({ name }) => name.toLowerCase() === given.trim().toLowerCase());
  if (called.length !== 1) throw whichTeam(found);
  return called[0];
}

/** A repo's team, from those that teamsOf gave. A repo without one has the first. */
export const teamOfRepo = (found: Team[], repo: { teamId: string | null }): Team => found.find((team) => team.id === repo.teamId) ?? found[0];

/** The ids of the workspace's teams that someone is in. */
async function teamsWith(db: Db, workspaceId: string, userId: string): Promise<string[]> {
  const itsTeams = db.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, workspaceId), isLive));
  const joined = await db.select({ id: teamMembers.teamId }).from(teamMembers).where(and(inArray(teamMembers.teamId, itsTeams), eq(teamMembers.userId, userId)));
  return joined.map((row) => row.id);
}

/** The team that a repo starts in: the only one of whoever creates it, else the first, which is null. */
export async function teamForRepo(db: Db, workspaceId: string, userId: string): Promise<string | null> {
  const [first] = await teamsOf(db, workspaceId);
  const own = await teamsWith(db, workspaceId, userId);
  return own.length === 1 && own[0] !== first.id ? own[0] : null;
}

/**
 * The teams for the app: which ones this person is in, and how many tickets wait in Triage. It is asked on every load, so
 * only the teams in their sidebar are counted: their own, or all when they are in none. The others say 0.
 */
export async function teamsFor(db: Db, workspaceId: string, userId: string) {
  const found = await teamsOf(db, workspaceId);
  const mine = new Set(await teamsWith(db, workspaceId, userId));
  const shown = found.filter((team) => team.triage && (mine.has(team.id) || !mine.size)).map((team) => team.id);
  const waiting = (
    await Promise.all(
      inBatches(shown).map((ids) =>
        db
          .select({ id: workItems.teamId, many: sql<number>`count(*)` })
          .from(workItems)
          .where(and(inArray(workItems.teamId, ids), eq(workItems.status, "inbox")))
          .groupBy(workItems.teamId),
      ),
    )
  ).flat();
  return found.map((team) => ({ ...team, mine: mine.has(team.id), inTriage: waiting.find((row) => row.id === team.id)?.many ?? 0 }));
}

type Taken = { teamId: string; key: string; current: boolean };

/** Throws unless a team can have this key. Former keys are taken too: their numbers still lead to their team's tickets. */
function readKey(given: unknown, taken: Taken[], teamId?: string): string {
  const key = typeof given === "string" ? given.trim().toUpperCase() : "";
  if (!TEAM_KEY.test(key)) throw new Error("Invalid key: use 1 to 7 letters or digits, starting with a letter");
  if (taken.some((row) => row.key === key && row.teamId !== teamId)) throw new Error(`Invalid key: ${key} is or was another team's key`);
  return key;
}

/**
 * Runs `write` with the keys that are taken. Another team can take one of the same name at that moment. Then nothing is
 * written, and it runs again: a suggested key becomes another one, and a typed one is refused.
 */
async function withKeys<T>(db: Db, workspaceId: string, write: (taken: Taken[]) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    const taken = await db.select({ teamId: teamKeys.teamId, key: teamKeys.key, current: teamKeys.current }).from(teamKeys).where(eq(teamKeys.workspaceId, workspaceId));
    try {
      return await write(taken);
    } catch (error) {
      if (tries === 5 || !isConflict(error, "team_keys.key")) throw error;
    }
  }
}

export async function createTeam(
  db: Db,
  workspaceId: string,
  input: { name: string; key?: string; shipsCode?: boolean },
  memberIds: string[],
): Promise<Team> {
  const name = readName(input.name);
  if (input.shipsCode !== undefined) assertFlag("shipsCode", input.shipsCode);
  return withKeys(db, workspaceId, async (taken) => {
    const last = (await teamsOf(db, workspaceId)).at(-1)!;
    const key = readKey(input.key ?? suggestKey(name, taken.map((row) => row.key)), taken);
    const team = { id: id("team"), name, key, shipsCode: input.shipsCode ?? true, position: last.position + 1 };
    const writes = teamWrites(db, { ...team, workspaceId, createdAt: now() }, memberIds);
    await db.batch([writes.team, writes.key, writes.columns, ...writes.members]);
    return { ...team, triage: true };
  });
}

/** Gives the repos without a team the first one, which is what having none means, before another team becomes the first. */
export const settleRepos = (db: Db, workspaceId: string) =>
  db
    .update(repos)
    .set({ teamId: sql`(SELECT id FROM teams WHERE workspace_id = ${workspaceId} AND ${isLive} ORDER BY position, id LIMIT 1)` })
    .where(and(eq(repos.workspaceId, workspaceId), sql`${repos.teamId} IS NULL`));

/** A line in the history of many tickets at once. `which` is what follows SELECT's columns, and `body` can use its rows. */
export const activityFor = (db: Db, by: { name: string }, kind: string, body: SQL, which: SQL) =>
  db.insert(activity).select(sql`SELECT 'act_' || lower(hex(randomblob(16))), workspace_id, id, ${by.name}, ${kind}, ${body}, ${now()} ${which}`);

export const TO_BACKLOG = "Moved to backlog"; // as updateWorkItem in work.ts words it

/** Makes this key the team's own. The one it had becomes a former one, and one of those can come back. */
function keyWrites(db: Db, workspaceId: string, teamId: string, key: string, taken: Taken[]): BatchItem<"sqlite">[] {
  const before = taken.find((row) => row.key === key);
  if (before?.current) return [];
  const ours = and(eq(teamKeys.workspaceId, workspaceId), eq(teamKeys.teamId, teamId));
  const still = sql`EXISTS (SELECT 1 FROM teams WHERE id = ${teamId} AND ${isLive})`;
  return [
    db.update(teamKeys).set({ current: false }).where(and(ours, isCurrent)),
    before
      ? db.update(teamKeys).set({ current: true }).where(and(ours, eq(teamKeys.key, key), still))
      : insertIf(db, teamKeys, { workspaceId, teamId, key, current: sql`1` }, and(eq(teams.id, teamId), isLive)!, teams),
  ];
}

/**
 * Changes a team, all of it or nothing. What is left out stays. `position` is its place among the teams, from 0. Turning
 * Triage off moves what waits there to the top of Backlog. Its tickets' updated_at stays, as nobody worked on them.
 */
export async function updateTeam(
  db: Db,
  workspaceId: string,
  teamId: string,
  change: { name?: string; key?: string; triage?: boolean; position?: number },
  by: { name: string },
): Promise<Team> {
  const name = change.name === undefined ? undefined : readName(change.name);
  if (change.triage !== undefined) assertFlag("triage", change.triage);
  if (change.position !== undefined) assertPlace(change.position);
  await findTeam(db, workspaceId, teamId);
  await withKeys(db, workspaceId, async (taken) => {
    const writes: BatchItem<"sqlite">[] = [];
    if (change.key !== undefined) writes.push(...keyWrites(db, workspaceId, teamId, readKey(change.key, taken, teamId), taken));
    if (name !== undefined || change.triage !== undefined) writes.push(db.update(teams).set({ name, triage: change.triage }).where(eq(teams.id, teamId)));
    if (change.triage === false) {
      const waiting = and(eq(workItems.teamId, teamId), eq(workItems.status, "inbox"))!;
      const toBacklog = { status: "backlog", columnId: firstColumn(teamId, "backlog"), place: sql`moving.place` };
      writes.push(
        activityFor(db, by, "status", sql`${TO_BACKLOG}`, sql`FROM work_items WHERE team_id = ${teamId} AND status = 'inbox'`),
        db.update(workItems).set(toBacklog).from(toTop(waiting)).where(eq(workItems.id, sql`moving.id`)),
      );
    }
    if (change.position !== undefined) {
      writes.push(settleRepos(db, workspaceId), putAt(db, teams, teamId, change.position, sql`workspace_id = ${workspaceId} AND ${isLive}`));
    }
    if (writes.length) await db.batch(writes as [BatchItem<"sqlite">]);
  });
  return findTeam(db, workspaceId, teamId);
}

type NewTicket = Omit<typeof workItems.$inferInsert, "number" | "place"> & { teamId: string; status: string };

/**
 * Saves a ticket with its team's next number, at the top of `columnId` or else of the team's first column of its status. In
 * one batch, so that two tickets at once can't get the same number. A ticket for Triage goes to Backlog if the team has
 * turned it off by then. Null when the team has been deleted since it was read, and then nothing is saved.
 */
export async function insertNumbered(db: Db, item: NewTicket): Promise<number | null> {
  const team = and(eq(teams.id, item.teamId), isLive)!;
  const status = item.status === "inbox" ? landingIn(teams.triage, "inbox") : item.status;
  const row = { ...item, number: sql`${teams.lastNumber}`, status, columnId: columnFor(item.columnId, item.teamId, status), place: top() };
  const [, [made]] = await db.batch([
    db.update(teams).set({ lastNumber: sql`${teams.lastNumber} + 1` }).where(team),
    insertIf(db, workItems, row, team, teams).returning({ number: workItems.number }),
  ]);
  return made?.number ?? null;
}

/**
 * The id of the ticket with this number, or null if the workspace has none. It can be a number the ticket had before, as
 * a key and a number never go to another one. Anything that isn't a number is taken for an id and comes back as it is.
 */
export const ticketId = async (db: Db, workspaceId: string, idOrNumber: string): Promise<string | null> => (await ticketIds(db, workspaceId, [idOrNumber]))[0];

/** The same for several, in their order. */
export async function ticketIds(db: Db, workspaceId: string, idsOrNumbers: string[]): Promise<Array<string | null>> {
  const lookUps = idsOrNumbers.map((given) => {
    const asked = parseNumber(given);
    if (!asked) return null;
    return db
      .select({ now: workItems.id, before: formerNumbers.workItemId })
      .from(teamKeys)
      .leftJoin(workItems, and(eq(workItems.teamId, teamKeys.teamId), eq(workItems.number, asked.number)))
      .leftJoin(formerNumbers, and(eq(formerNumbers.teamId, teamKeys.teamId), eq(formerNumbers.number, asked.number)))
      .where(and(eq(teamKeys.workspaceId, workspaceId), eq(teamKeys.key, asked.key)));
  });
  const [first, ...rest] = lookUps.filter((lookUp) => lookUp !== null);
  const found = first ? await db.batch([first, ...rest]) : [];
  return idsOrNumbers.map((given, i) => {
    if (!lookUps[i]) return given;
    const [ticket] = found.shift()!;
    return ticket?.now ?? ticket?.before ?? null;
  });
}

/** What a link to a ticket or a repo in the app leads to: the page, and the id, number or slug in it. */
export function appLink(text: string) {
  const [, page, key] = text.match(/\/app\/(work|repos|projects)\/([^/?#\s]+)/) ?? [];
  return page ? { page, key } : null;
}

/** As ticketId, but it also takes a link to the ticket. A repo's slug can look like a number, so its link is none. */
export async function ticketFrom(db: Db, workspaceId: string, given: string): Promise<string | null> {
  const link = appLink(given);
  return link && link.page !== "work" ? null : ticketId(db, workspaceId, link?.key ?? given);
}

/** A ticket's number as people write it. An old Worker's ticket has none until the next start. */
export const written = (key: string | null | undefined, number: number | null) => (key && number !== null ? `${key}-${number}` : null);

/** Joins their team's key of today to a query's tickets, for `written`. */
export const keyOfTicket = and(eq(teamKeys.teamId, workItems.teamId), isCurrent);

/** Gives tickets their number as people write it, with their team's key of today. Reads the workspace's keys once. */
export async function numbering(db: Db, workspaceId: string) {
  const rows = await db
    .select({ teamId: teamKeys.teamId, key: teamKeys.key })
    .from(teamKeys)
    .where(and(eq(teamKeys.workspaceId, workspaceId), isCurrent));
  const keys = new Map(rows.map((row) => [row.teamId, row.key]));
  return <T extends { teamId: string | null; number: number | null }>(item: T) => ({
    ...item,
    number: written(keys.get(item.teamId ?? ""), item.number),
  });
}
