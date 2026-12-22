import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { contextPages, projects } from "../db/schema";
import { canonicalRepoUrl, repoKey } from "./github-url";
import { id, now, slugify } from "./ids";
import { isRepoConflict } from "./repo-conflict";
import { recordRevision, type Who } from "./revisions";

export type ProjectRow = typeof projects.$inferSelect;

const TAKEN = "Another project already uses this repo";

export async function uniqueSlug(db: Db, workspaceId: string, name: string) {
  const base = slugify(name);
  let slug = base;
  let i = 2;
  while (true) {
    const existing = await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.slug, slug)))
      .get();
    if (!existing) return slug;
    slug = `${base}-${i}`;
    i += 1;
  }
}

export async function createProject(
  db: Db,
  workspaceId: string,
  input: { name: string; description?: string; repoUrl?: string | null },
  who: Who,
): Promise<ProjectRow> {
  const name = input.name?.trim();
  if (!name) throw new Error("Name is required");
  const repoUrl = canonicalRepoUrl(input.repoUrl);
  if (repoUrl) await backfillRepoKeys(db, workspaceId);
  const project: ProjectRow = {
    id: id("prj"),
    workspaceId,
    name,
    slug: await uniqueSlug(db, workspaceId, name),
    description: input.description || "",
    repoUrl,
    repoKey: repoKey(repoUrl),
    createdAt: now(),
    requiredChecks: "[]",
    requireProof: 0,
  };
  try {
    await db.insert(projects).values(project);
  } catch (error) {
    if (isRepoConflict(error)) throw new Error(TAKEN);
    throw error;
  }
  await db.insert(contextPages).values({
    id: id("ctx"),
    workspaceId,
    projectId: project.id,
    title: `${project.name} context`,
    body: project.description || "Add product intent, stack, environments, and current goals.",
    updatedAt: project.createdAt,
  });
  await recordRevision(db, {
    workspaceId,
    projectId: project.id,
    entityType: "project",
    entityId: project.id,
    action: "create",
    title: project.name,
    before: null,
    who,
  });
  return project;
}

// Fields left out keep their value. A null or empty repoUrl clears the repo.
export async function updateProject(
  db: Db,
  workspaceId: string,
  projectId: string,
  change: { name?: string; description?: string; repoUrl?: string | null },
  who: Who,
): Promise<ProjectRow> {
  const old = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .get();
  if (!old) throw new Error("Project not found");
  const repoUrl = change.repoUrl === undefined ? old.repoUrl : canonicalRepoUrl(change.repoUrl);
  if (repoUrl) await backfillRepoKeys(db, workspaceId);
  const next = {
    name: change.name?.trim() || old.name,
    description: change.description ?? old.description,
    repoUrl,
    repoKey: repoUrl === old.repoUrl && old.repoKey ? old.repoKey : repoKey(repoUrl),
  };
  if (next.repoKey && next.repoKey !== old.repoKey) {
    const owner = await byKey(db, workspaceId, next.repoKey);
    if (owner && owner.id !== old.id) throw new Error(TAKEN);
  }
  try {
    await db.update(projects).set(next).where(eq(projects.id, old.id));
  } catch (error) {
    if (isRepoConflict(error)) throw new Error(TAKEN);
    throw error;
  }
  // After the write, so a refused change leaves no revision behind.
  await recordRevision(db, {
    workspaceId,
    projectId: old.id,
    entityType: "project",
    entityId: old.id,
    action: "update",
    title: next.name,
    before: old,
    who,
  });
  return { ...old, ...next };
}

// Projects made before repo keys existed have a repoUrl but no key. Key them oldest first, so when
// two share a repo the older one keeps it.
async function backfillRepoKeys(db: Db, workspaceId: string) {
  const pending = (
    await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), isNotNull(projects.repoUrl), isNull(projects.repoKey)))
      .orderBy(asc(projects.createdAt))
  ).filter((row) => repoKey(row.repoUrl)); // rows that can't be keyed never need the second query
  if (!pending.length) return;
  const taken = new Set(
    (await db.select().from(projects).where(eq(projects.workspaceId, workspaceId)))
      .map((row) => row.repoKey)
      .filter(Boolean),
  );
  for (const row of pending) {
    const key = repoKey(row.repoUrl);
    if (!key || taken.has(key)) continue;
    taken.add(key);
    await db.update(projects).set({ repoKey: key }).where(eq(projects.id, row.id));
  }
}

async function byKey(db: Db, workspaceId: string, key: string) {
  return (
    (await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.repoKey, key)))
      .get()) ?? null
  );
}

export const projectsByAge = (db: Db, workspaceId: string) =>
  db.select().from(projects).where(eq(projects.workspaceId, workspaceId)).orderBy(asc(projects.createdAt));

/** A project made by hand, with no repo yet, that is named after this repo. */
const madeByHand = (rows: ProjectRow[], canonical: string) => {
  const name = canonical.split("/").pop()!.toLowerCase();
  return rows.find((row) => !row.repoUrl && (row.name.toLowerCase() === name || row.slug.toLowerCase() === name));
};

type Choice = { slug: string; name: string; repoUrl: string | null };

/** Every project, with its repo to tell them apart. A chat has no repo, and may be about any of them. */
const choices = (rows: ProjectRow[]): Choice[] => rows.map(({ slug, name, repoUrl }) => ({ slug, name, repoUrl }));

/** The project that has this repo, or else one made by hand for it. */
function forRepo(rows: ProjectRow[], repoUrl: string | undefined) {
  const key = repoKey(repoUrl);
  if (!key) return undefined;
  return (
    rows.find((row) => row.repoKey === key) ??
    rows.find((row) => !row.repoKey && repoKey(row.repoUrl) === key) ??
    madeByHand(rows, canonicalRepoUrl(repoUrl)!)
  );
}

/** The project a folder belongs to: the one named, or the one for its repo. Finds, never creates or changes. */
export async function matchProject(
  db: Db,
  workspaceId: string,
  input: { repoUrl?: string; project?: string },
): Promise<ProjectRow | null> {
  return pickProject(await projectsByAge(db, workspaceId), input);
}

export function pickProject(rows: ProjectRow[], input: { repoUrl?: string; project?: string }): ProjectRow | null {
  const named = input.project ? rows.find((row) => row.id === input.project || row.slug === input.project) : undefined;
  return named ?? forRepo(rows, input.repoUrl) ?? null;
}

/** Opens what openProject would, but never creates a project or saves anything on one. For read-only connections. */
export async function findProjectToOpen(
  db: Db,
  workspaceId: string,
  input: { repoUrl?: string; project?: string; create?: boolean },
): Promise<{ project: ProjectRow; created: boolean } | { choose: Choice[] }> {
  const rows = await projectsByAge(db, workspaceId);
  if (input.project) {
    const found = rows.find((row) => row.id === input.project || row.slug === input.project);
    if (!found) throw new Error("Project not found");
    return { project: found, created: false };
  }
  const match = forRepo(rows, input.repoUrl);
  if (match) return { project: match, created: false };
  if (repoKey(input.repoUrl) || input.create) throw new Error("No project for this repo yet, and this connection is read-only so it can't create one.");
  return { choose: choices(rows) };
}

export async function openProject(
  db: Db,
  workspaceId: string,
  input: { repoUrl?: string; folder?: string; project?: string; create?: boolean },
  who: Who,
): Promise<{ project: ProjectRow; created: boolean } | { choose: Choice[] }> {
  const all = () => projectsByAge(db, workspaceId);

  if (input.project) {
    const found = (await all()).find((row) => row.id === input.project || row.slug === input.project);
    if (!found) throw new Error("Project not found");
    return { project: found, created: false };
  }

  const key = repoKey(input.repoUrl);
  if (input.repoUrl && key) {
    await backfillRepoKeys(db, workspaceId);
    const match = await byKey(db, workspaceId, key);
    if (match) return { project: match, created: false };

    const canonical = canonicalRepoUrl(input.repoUrl)!;
    const name = canonical.split("/").pop()!;
    const adoptable = madeByHand(await all(), canonical);
    if (adoptable) {
      return { project: await updateProject(db, workspaceId, adoptable.id, { repoUrl: canonical }, who), created: false };
    }
    try {
      return { project: await createProject(db, workspaceId, { name, repoUrl: canonical }, who), created: true };
    } catch (error) {
      const winner = error instanceof Error && error.message === TAKEN ? await byKey(db, workspaceId, key) : null;
      if (winner) return { project: winner, created: false };
      throw error;
    }
  }

  if (input.create) {
    const name = input.folder?.trim();
    if (!name) throw new Error("folder is required to create a project");
    return { project: await createProject(db, workspaceId, { name }, who), created: true };
  }
  return { choose: choices(await all()) };
}
