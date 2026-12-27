import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { contextPages, repos } from "../db/schema";
import { runsBetweenGitChanges } from "./git-changes";
import { canonicalRepoUrl, repoKey } from "./github-url";
import { id, now, slugify } from "./ids";
import { isRepoConflict } from "./repo-conflict";
import { NEVER_CHECKED, recordRevision, type Who } from "./revisions";

export type RepoRow = typeof repos.$inferSelect;

/** The repo's own checks. A broken list counts as none. */
export function ownChecks(repo: Pick<RepoRow, "requiredChecks">): string[] {
  try {
    const checks: unknown = JSON.parse(repo.requiredChecks);
    return Array.isArray(checks) && checks.every((check) => typeof check === "string") ? checks : [];
  } catch {
    return [];
  }
}

/** For the app: without the time of the last merge check, which would make every check look like a change. */
export const publicRepo = ({ mergesCheckedAt, ...repo }: RepoRow) => ({
  ...repo,
  requiredChecks: ownChecks(repo),
  requireProof: Boolean(repo.requireProof),
});

const MOST_CHECKS = 20;
const LONGEST_CHECK = 200;
const SCRIPT = "Put it in a script, such as a package script, and list the command that runs the script.";
/** A command without what is quoted or escaped in it. An unclosed quote stays. */
const unquoted = (check: string) =>
  check.replace(/\\.|'[^']*'|"(?:\\.|[^"\\])*"|(?<!\S)#.*/g, (part) => (part.startsWith("#") ? part.replace(/['"]/g, "") : "x"));
const LINE_BREAK = /[\r\n\u2028\u2029]/;
// One with these outside its quotes doesn't run as a command of its own.
const BROKEN: Array<[pattern: RegExp, why: string]> = [
  [/['"]/, "it has a quote that is never closed. Close it."],
  [/(?<!<)<<(?!<)/, `"<<" waits for more lines, and a check is a single line. ${SCRIPT}`],
  [/^#|&&\s*#/, 'after "#" it is only a comment, so nothing runs. Leave out the "#".'],
];
const QUOTED = `Versolle doesn't accept "|", ";", "&", "\`" or parentheses, not even in quotes. ${SCRIPT}`;
// A check with one of these never has a certain result, so it could never count.
const NEVER_COUNTS: Array<[pattern: RegExp, why: string]> = [
  [/\|/, 'with "|" the result of the check itself is lost. Write the command without it.'],
  [/;/, 'with ";" a failure can go unnoticed. Write "&&" instead, or list each command as a check of its own.'],
  [/`|\$\(/, `the result of a command inside a command is lost. ${SCRIPT}`],
  [/[()]/, `parentheses hide the result. Leave them out. If the command needs them: ${SCRIPT}`],
  [/(?<![&>])&(?![&>])|&&\s*$/, 'a single "&", or one at the end, means nobody waits for the result. Leave it out, or write "&&" between two commands.'],
  [/\btimeout\b.*\s--preserve-status\b/, "with --preserve-status a check that was stopped can look passed. Leave that option out."],
];

/** Why a check could never count, and what to write instead. */
function whyNever(check: string): string | undefined {
  if (LINE_BREAK.test(check)) return "it has a line break. List each command as a check of its own.";
  const outside = unquoted(check);
  const broken = BROKEN.find(([pattern]) => pattern.test(outside));
  if (broken) return broken[1];
  const found = NEVER_COUNTS.find(([pattern]) => pattern.test(check));
  if (found) return found[0].test(outside) ? found[1] : QUOTED;
  if (runsBetweenGitChanges(check)) return "between two git commands that may change files, a check may not run on the current code. Leave those git commands out.";
}

/** A repo's own checks as they are saved. Throws for one that could never count. */
function parseRequiredChecks(value: unknown): string {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) throw new Error("Invalid requiredChecks: it must be a list of commands");
  const checks = [...new Set(value.map((entry) => entry.trim()).filter(Boolean))];
  if (checks.length > MOST_CHECKS) throw new Error(`Invalid requiredChecks: a project can list at most ${MOST_CHECKS} checks`);
  for (const check of checks) {
    const name = `Invalid check "${check.length > 60 ? `${check.slice(0, 59)}…` : check}"`;
    if (check.length > LONGEST_CHECK) throw new Error(`${name}: a check can be at most ${LONGEST_CHECK} characters. ${SCRIPT}`);
    const problem = whyNever(check);
    if (problem) throw new Error(`${name}: ${problem}`);
  }
  return JSON.stringify(checks);
}

function parseRequireProof(value: unknown): number {
  if (typeof value !== "boolean") throw new Error("Invalid requireProof: it must be true or false");
  return Number(value);
}

const TAKEN = "Another project already uses this repo";

export async function uniqueSlug(db: Db, workspaceId: string, name: string) {
  const base = slugify(name);
  let slug = base;
  let i = 2;
  while (true) {
    const existing = await db
      .select()
      .from(repos)
      .where(and(eq(repos.workspaceId, workspaceId), eq(repos.slug, slug)))
      .get();
    if (!existing) return slug;
    slug = `${base}-${i}`;
    i += 1;
  }
}

export async function createRepo(
  db: Db,
  workspaceId: string,
  input: { name: string; description?: string; repoUrl?: string | null },
  who: Who,
): Promise<RepoRow> {
  const name = input.name?.trim();
  if (!name) throw new Error("Name is required");
  const repoUrl = canonicalRepoUrl(input.repoUrl);
  if (repoUrl) await backfillRepoKeys(db, workspaceId);
  const repo: RepoRow = {
    id: id("prj"),
    workspaceId,
    name,
    slug: await uniqueSlug(db, workspaceId, name),
    description: input.description || "",
    repoUrl,
    repoKey: repoKey(repoUrl),
    mergeReleases: null,
    mergesCheckedAt: null,
    mergesProblem: null,
    createdAt: now(),
    requiredChecks: "[]",
    requireProof: 0,
    teamId: null,
  };
  try {
    await db.insert(repos).values(repo);
  } catch (error) {
    if (isRepoConflict(error)) throw new Error(TAKEN);
    throw error;
  }
  await db.insert(contextPages).values({
    id: id("ctx"),
    workspaceId,
    repoId: repo.id,
    title: `${repo.name} context`,
    body: repo.description || "Add product intent, stack, environments, and current goals.",
    updatedAt: repo.createdAt,
  });
  await recordRevision(db, {
    workspaceId,
    repoId: repo.id,
    entityType: "project",
    entityId: repo.id,
    action: "create",
    title: repo.name,
    before: null,
    who,
  });
  return repo;
}

export type RepoChange = {
  name?: string;
  description?: string;
  repoUrl?: string | null;
  mergeReleases?: "yes" | "no" | null;
  requiredChecks?: unknown;
  requireProof?: unknown;
};

// Fields left out keep their value. A null or empty repoUrl clears the repo. Agents can't set mergeReleases or the proof
// settings.
export async function updateRepo(
  db: Db,
  workspaceId: string,
  repoId: string,
  change: RepoChange,
  who: Who,
): Promise<RepoRow> {
  if (![undefined, null, "yes", "no"].includes(change.mergeReleases)) throw new Error("Invalid mergeReleases: use yes, no or null");
  const old = await db
    .select()
    .from(repos)
    .where(and(eq(repos.id, repoId), eq(repos.workspaceId, workspaceId)))
    .get();
  if (!old) throw new Error("Project not found");
  const repoUrl = change.repoUrl === undefined ? old.repoUrl : canonicalRepoUrl(change.repoUrl);
  if (repoUrl) await backfillRepoKeys(db, workspaceId);
  const next = {
    name: change.name?.trim() || old.name,
    description: change.description ?? old.description,
    repoUrl,
    repoKey: repoUrl === old.repoUrl && old.repoKey ? old.repoKey : repoKey(repoUrl),
    ...(change.mergeReleases !== undefined && { mergeReleases: change.mergeReleases }),
    ...(change.requiredChecks !== undefined && { requiredChecks: parseRequiredChecks(change.requiredChecks) }),
    ...(change.requireProof !== undefined && { requireProof: parseRequireProof(change.requireProof) }),
    ...(repoUrl !== old.repoUrl && NEVER_CHECKED),
  };
  if (next.repoKey && next.repoKey !== old.repoKey) {
    const owner = await byKey(db, workspaceId, next.repoKey);
    if (owner && owner.id !== old.id) throw new Error(TAKEN);
  }
  try {
    await db.update(repos).set(next).where(eq(repos.id, old.id));
  } catch (error) {
    if (isRepoConflict(error)) throw new Error(TAKEN);
    throw error;
  }
  // Revisions don't keep the proof settings, so a change of only those makes none.
  const versioned = [change.name, change.description, change.repoUrl, change.mergeReleases].some((value) => value !== undefined);
  if (!versioned && (change.requiredChecks !== undefined || change.requireProof !== undefined)) return { ...old, ...next };
  // After the write, so a refused change leaves no revision behind.
  await recordRevision(db, {
    workspaceId,
    repoId: old.id,
    entityType: "project",
    entityId: old.id,
    action: "update",
    title: next.name,
    before: old,
    who,
  });
  return { ...old, ...next };
}

// Repos made before repo keys existed have a repoUrl but no key. Key them oldest first, so when
// two share a repo the older one keeps it.
async function backfillRepoKeys(db: Db, workspaceId: string) {
  const pending = (
    await db
      .select()
      .from(repos)
      .where(and(eq(repos.workspaceId, workspaceId), isNotNull(repos.repoUrl), isNull(repos.repoKey)))
      .orderBy(asc(repos.createdAt))
  ).filter((row) => repoKey(row.repoUrl)); // rows that can't be keyed never need the second query
  if (!pending.length) return;
  const taken = new Set(
    (await db.select().from(repos).where(eq(repos.workspaceId, workspaceId)))
      .map((row) => row.repoKey)
      .filter(Boolean),
  );
  for (const row of pending) {
    const key = repoKey(row.repoUrl);
    if (!key || taken.has(key)) continue;
    taken.add(key);
    await db.update(repos).set({ repoKey: key }).where(eq(repos.id, row.id));
  }
}

async function byKey(db: Db, workspaceId: string, key: string) {
  return (
    (await db
      .select()
      .from(repos)
      .where(and(eq(repos.workspaceId, workspaceId), eq(repos.repoKey, key)))
      .get()) ?? null
  );
}

export const reposByAge = (db: Db, workspaceId: string) =>
  db.select().from(repos).where(eq(repos.workspaceId, workspaceId)).orderBy(asc(repos.createdAt));

/** A repo made by hand, with no repo yet, that is named after this repo. */
const madeByHand = (rows: RepoRow[], canonical: string) => {
  const name = canonical.split("/").pop()!.toLowerCase();
  return rows.find((row) => !row.repoUrl && (row.name.toLowerCase() === name || row.slug.toLowerCase() === name));
};

type Choice = { slug: string; name: string; repoUrl: string | null };

/** Every repo, with its address to tell them apart. A chat has no repo, and may be about any of them. */
const choices = (rows: RepoRow[]): Choice[] => rows.map(({ slug, name, repoUrl }) => ({ slug, name, repoUrl }));

/** The one that has this address, or else one made by hand for it. */
function forRepo(rows: RepoRow[], repoUrl: string | undefined) {
  const key = repoKey(repoUrl);
  if (!key) return undefined;
  return (
    rows.find((row) => row.repoKey === key) ??
    rows.find((row) => !row.repoKey && repoKey(row.repoUrl) === key) ??
    madeByHand(rows, canonicalRepoUrl(repoUrl)!)
  );
}

/** The repo a folder belongs to: the one named, or the one for its address. Finds, never creates or changes. */
export async function matchRepo(
  db: Db,
  workspaceId: string,
  input: { repoUrl?: string; repo?: string },
): Promise<RepoRow | null> {
  return pickRepo(await reposByAge(db, workspaceId), input);
}

export function pickRepo(rows: RepoRow[], input: { repoUrl?: string; repo?: string }): RepoRow | null {
  const named = input.repo ? rows.find((row) => row.id === input.repo || row.slug === input.repo) : undefined;
  return named ?? forRepo(rows, input.repoUrl) ?? null;
}

/** Opens what openRepo would, but never creates a repo or saves anything on one. For read-only connections. */
export async function findRepoToOpen(
  db: Db,
  workspaceId: string,
  input: { repoUrl?: string; repo?: string; create?: boolean },
): Promise<{ repo: RepoRow; created: boolean } | { choose: Choice[] }> {
  const rows = await reposByAge(db, workspaceId);
  if (input.repo) {
    const found = rows.find((row) => row.id === input.repo || row.slug === input.repo);
    if (!found) throw new Error("Project not found");
    return { repo: found, created: false };
  }
  const match = forRepo(rows, input.repoUrl);
  if (match) return { repo: match, created: false };
  if (repoKey(input.repoUrl) || input.create) throw new Error("No project for this repo yet, and this connection is read-only so it can't create one.");
  return { choose: choices(rows) };
}

export async function openRepo(
  db: Db,
  workspaceId: string,
  input: { repoUrl?: string; folder?: string; repo?: string; create?: boolean },
  who: Who,
): Promise<{ repo: RepoRow; created: boolean } | { choose: Choice[] }> {
  const all = () => reposByAge(db, workspaceId);

  if (input.repo) {
    const found = (await all()).find((row) => row.id === input.repo || row.slug === input.repo);
    if (!found) throw new Error("Project not found");
    return { repo: found, created: false };
  }

  const key = repoKey(input.repoUrl);
  if (input.repoUrl && key) {
    await backfillRepoKeys(db, workspaceId);
    const match = await byKey(db, workspaceId, key);
    if (match) return { repo: match, created: false };

    const canonical = canonicalRepoUrl(input.repoUrl)!;
    const name = canonical.split("/").pop()!;
    const adoptable = madeByHand(await all(), canonical);
    if (adoptable) {
      return { repo: await updateRepo(db, workspaceId, adoptable.id, { repoUrl: canonical }, who), created: false };
    }
    try {
      return { repo: await createRepo(db, workspaceId, { name, repoUrl: canonical }, who), created: true };
    } catch (error) {
      const winner = error instanceof Error && error.message === TAKEN ? await byKey(db, workspaceId, key) : null;
      if (winner) return { repo: winner, created: false };
      throw error;
    }
  }

  if (input.create) {
    const name = input.folder?.trim();
    if (!name) throw new Error("folder is required to create a project");
    return { repo: await createRepo(db, workspaceId, { name }, who), created: true };
  }
  return { choose: choices(await all()) };
}
