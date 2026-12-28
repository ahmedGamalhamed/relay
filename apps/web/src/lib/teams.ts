// Teams, and the numbers their tickets go by, such as ENG-42.
import { and, asc, eq, sql } from "drizzle-orm";
import { COLUMN_NAMES, parseNumber, suggestKey, TEAM_KEY, WORK_STATUSES } from "@relay/shared";
import type { Db } from "../db";
import { boardColumns, formerNumbers, members, teamKeys, teamMembers, teams, workItems, workspaces } from "../db/schema";
import { firstColumn } from "./columns";
import { id, now } from "./ids";

export type Team = { id: string; name: string; key: string; triage: boolean; shipsCode: boolean; position: number };
type NewTeam = Pick<Team, "id" | "name" | "key" | "shipsCode" | "position"> & { workspaceId: string; createdAt: number };
type Workspace = Pick<typeof workspaces.$inferSelect, "id" | "name" | "slug" | "createdAt">;

/** Puts someone in a team. It can also go in a batch. */
export const joinTeam = (db: Db, workspaceId: string, teamId: string, userId: string) =>
  db.insert(teamMembers).values({ workspaceId, teamId, userId }).onConflictDoNothing();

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

const readTeams = (db: Db, workspaceId: string): Promise<Team[]> =>
  db
    .select({ id: teams.id, name: teams.name, key: teamKeys.key, triage: teams.triage, shipsCode: teams.shipsCode, position: teams.position })
    .from(teams)
    .innerJoin(teamKeys, and(eq(teamKeys.teamId, teams.id), eq(teamKeys.workspaceId, workspaceId), isCurrent))
    .where(eq(teams.workspaceId, workspaceId))
    .orderBy(asc(teams.position), asc(teams.id));

/** A workspace's teams in their order. One that a Worker from before teams made gets its first team here. */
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

export async function createTeam(
  db: Db,
  workspaceId: string,
  input: { name: string; key?: string; shipsCode?: boolean },
  memberIds: string[],
): Promise<Team> {
  const last = (await teamsOf(db, workspaceId)).at(-1)!;
  // Former keys too: their numbers still lead to the tickets of the team that had them.
  const taken = (await db.select({ key: teamKeys.key }).from(teamKeys).where(eq(teamKeys.workspaceId, workspaceId))).map((row) => row.key);
  const key = input.key?.trim().toUpperCase() ?? suggestKey(input.name, taken);
  if (!TEAM_KEY.test(key)) throw new Error("Invalid key: use 1 to 7 letters or digits, starting with a letter");
  if (taken.includes(key)) throw new Error(`Invalid key: ${key} is or was another team's key`);
  const team = { id: id("team"), name: input.name, key, shipsCode: input.shipsCode ?? true, position: last.position + 1 };
  const writes = teamWrites(db, { ...team, workspaceId, createdAt: now() }, memberIds);
  await db.batch([writes.team, writes.key, writes.columns, ...writes.members]);
  return { ...team, triage: true };
}

type NewTicket = Omit<typeof workItems.$inferInsert, "number" | "columnId"> & { teamId: string; status: string };

/**
 * Saves a ticket in its team's first column of its status, with the team's next number. In one batch, so that two tickets
 * at once can't get the same one.
 */
export async function insertNumbered(db: Db, item: NewTicket): Promise<number> {
  const [, [made]] = await db.batch([
    db.update(teams).set({ lastNumber: sql`${teams.lastNumber} + 1` }).where(eq(teams.id, item.teamId)),
    db
      .insert(workItems)
      .values({ ...item, number: sql`(SELECT last_number FROM teams WHERE id = ${item.teamId})`, columnId: firstColumn(item.teamId, item.status) })
      .returning({ number: workItems.number }),
  ]);
  return made.number!;
}

/**
 * The id of the ticket with this number, or null if the workspace has none. It can be a number the ticket had before, as
 * a key and a number never go to another one. Anything that isn't a number is taken for an id and comes back as it is.
 */
export async function ticketId(db: Db, workspaceId: string, idOrNumber: string): Promise<string | null> {
  const asked = parseNumber(idOrNumber);
  if (!asked) return idOrNumber;
  const found = await db
    .select({ now: workItems.id, before: formerNumbers.workItemId })
    .from(teamKeys)
    .leftJoin(workItems, and(eq(workItems.teamId, teamKeys.teamId), eq(workItems.number, asked.number)))
    .leftJoin(formerNumbers, and(eq(formerNumbers.teamId, teamKeys.teamId), eq(formerNumbers.number, asked.number)))
    .where(and(eq(teamKeys.workspaceId, workspaceId), eq(teamKeys.key, asked.key)))
    .get();
  return found?.now ?? found?.before ?? null;
}

/** What a link to a ticket or a project in the app leads to: the page, and the id, number or slug in it. */
export function appLink(text: string) {
  const [, page, key] = text.match(/\/app\/(work|projects)\/([^/?#\s]+)/) ?? [];
  return page ? { page, key } : null;
}

/** As ticketId, but it also takes a link to the ticket. A project's slug can look like a number, so its link is none. */
export async function ticketFrom(db: Db, workspaceId: string, given: string): Promise<string | null> {
  const link = appLink(given);
  return link?.page === "projects" ? null : ticketId(db, workspaceId, link?.key ?? given);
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
