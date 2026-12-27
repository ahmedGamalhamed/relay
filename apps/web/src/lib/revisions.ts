import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db";
import { contextPages, notes, repos, revisions, rules, topics } from "../db/schema";
import { canonicalRepoUrl, repoKey } from "./github-url";
import { isRepoConflict } from "./repo-conflict";
import { id, now } from "./ids";
import { TOPIC_LIMITS } from "@relay/shared";
import { assertNameFree, assertRoomForTopic } from "./topics";
import { countTopicNotes, TOPIC_FULL, touchTopics } from "./notes";

export type Who = { name: string; machine: string | null };
export type EntityType = "note" | "context" | "rule" | "project" | "topic";
export type Revision = Omit<typeof revisions.$inferSelect, "snapshot"> & { snapshot: Record<string, any> | null };

/** For a repo whose address changed: the last merge check was about another one. */
export const NEVER_CHECKED = { mergesCheckedAt: null, mergesProblem: null };

// The stored name is projectId.
const readSnapshot = (text: string): Record<string, any> => {
  const { projectId, ...snapshot } = JSON.parse(text);
  return projectId === undefined ? snapshot : { repoId: projectId, ...snapshot };
};

const parse = (row: typeof revisions.$inferSelect): Revision => ({
  ...row,
  snapshot: row.snapshot ? readSnapshot(row.snapshot) : null,
});

// Newest first. Revisions made in the same millisecond keep the order they were written in.
const newestFirst = [desc(revisions.changedAt), sql`${revisions}.rowid desc`] as const;

export async function recordRevision(
  db: Db,
  input: {
    workspaceId: string;
    repoId: string | null;
    entityType: EntityType;
    entityId: string;
    action: "create" | "update" | "remove" | "restore";
    title: string;
    before: Record<string, unknown> | null;
    who: Who;
    reason?: string;
  },
): Promise<void> {
  // A repo's proof settings are rules, not content: they aren't kept here, and a restore leaves them alone. Its last
  // merge check is bookkeeping, not part of the version.
  const { requiredChecks: _, requireProof: __, mergesCheckedAt: ___, repoId, ...before } = input.before ?? {};
  await db.insert(revisions).values({
    id: id("rev"),
    workspaceId: input.workspaceId,
    repoId: input.repoId,
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    title: input.title,
    // Stored as projectId, like the database's columns: a Worker from before may restore it.
    snapshot: input.before ? JSON.stringify({ ...before, projectId: repoId }) : null,
    reason: input.reason ?? null,
    changedBy: input.who.name,
    machine: input.who.machine,
    changedAt: now(),
  });
}

export async function listRevisions(
  db: Db,
  workspaceId: string,
  entityType: EntityType,
  entityId: string,
): Promise<Revision[]> {
  const rows = await db
    .select()
    .from(revisions)
    .where(
      and(
        eq(revisions.workspaceId, workspaceId),
        eq(revisions.entityType, entityType),
        eq(revisions.entityId, entityId),
      ),
    )
    .orderBy(...newestFirst);
  return rows.map(parse);
}

export async function recentChanges(
  db: Db,
  workspaceId: string,
  repoId: string | null,
  limit = 30,
): Promise<Revision[]> {
  const rows = await db
    .select()
    .from(revisions)
    .where(
      and(
        eq(revisions.workspaceId, workspaceId),
        repoId ? eq(revisions.repoId, repoId) : isNull(revisions.repoId),
      ),
    )
    .orderBy(...newestFirst)
    .limit(limit);
  return rows.map(parse);
}

export async function restoreRevision(
  db: Db,
  workspaceId: string,
  revisionId: string,
  who: Who,
): Promise<{ entityType: EntityType; entityId: string; mergeReleases?: unknown }> {
  const row = await db
    .select()
    .from(revisions)
    .where(and(eq(revisions.id, revisionId), eq(revisions.workspaceId, workspaceId)))
    .get();
  if (!row) throw new Error("Revision not found");
  const snapshot = row.snapshot ? readSnapshot(row.snapshot) : null;
  if (!snapshot) throw new Error("Nothing to restore");
  const entityType = row.entityType as EntityType;
  const entityId = row.entityId;
  const stamp = now();

  let current: Record<string, any> | undefined;
  let title: string;
  let repoId: string | null;
  if (entityType === "context") {
    current = await db
      .select()
      .from(contextPages)
      .where(and(eq(contextPages.id, entityId), eq(contextPages.workspaceId, workspaceId)))
      .get();
    if (!current) throw new Error("Context page not found");
    await db
      .update(contextPages)
      .set({ title: snapshot.title, body: snapshot.body, updatedAt: stamp })
      .where(eq(contextPages.id, entityId));
    title = snapshot.title;
    repoId = current.repoId;
  } else if (entityType === "rule") {
    current = await db
      .select()
      .from(rules)
      .where(and(eq(rules.id, entityId), eq(rules.workspaceId, workspaceId)))
      .get();
    if (!current) throw new Error("Rule not found");
    await db
      .update(rules)
      .set({ title: snapshot.title, body: snapshot.body, enforcement: snapshot.enforcement ?? null, updatedAt: stamp })
      .where(eq(rules.id, entityId));
    title = snapshot.title;
    repoId = current.repoId;
  } else if (entityType === "note") {
    current = await db
      .select()
      .from(notes)
      .where(and(eq(notes.id, entityId), eq(notes.workspaceId, workspaceId)))
      .get();
    if (!current) throw new Error("Note not found");
    // The version's place comes back with its text, unless the note would have to move to a repo that is gone, or to
    // a topic that is gone or removed, where nobody would find it. Old versions have no topicId.
    let place = { repoId: snapshot.repoId ?? null, topicId: snapshot.topicId ?? null };
    const repoGone =
      place.repoId &&
      !(await db
        .select({ id: repos.id })
        .from(repos)
        .where(and(eq(repos.id, place.repoId), eq(repos.workspaceId, workspaceId)))
        .get());
    const topicGone =
      place.topicId &&
      place.topicId !== current.topicId &&
      !(await db
        .select({ id: topics.id })
        .from(topics)
        .where(and(eq(topics.id, place.topicId), eq(topics.workspaceId, workspaceId), isNull(topics.removedAt)))
        .get());
    if (repoGone || topicGone) place = { repoId: current.repoId, topicId: current.topicId };
    const removedAt = snapshot.removedAt ?? null;
    // Coming back to life in a topic, or moving into one, takes one of its places.
    const joins = !removedAt && place.topicId && (current.removedAt || current.topicId !== place.topicId);
    if (joins && (await countTopicNotes(db, place.topicId)) >= TOPIC_LIMITS.notes) throw new Error(TOPIC_FULL);
    await db
      .update(notes)
      .set({ ...place, title: snapshot.title, body: snapshot.body, removedAt, updatedAt: stamp, updatedBy: who.name })
      .where(eq(notes.id, entityId));
    await touchTopics(db, current.topicId, place.topicId);
    title = snapshot.title;
    repoId = current.repoId;
  } else if (entityType === "topic") {
    current = await db
      .select()
      .from(topics)
      .where(and(eq(topics.id, entityId), eq(topics.workspaceId, workspaceId)))
      .get();
    if (!current) throw new Error("Topic not found");
    await assertNameFree(db, workspaceId, snapshot.name, entityId);
    if (current.removedAt && !snapshot.removedAt) await assertRoomForTopic(db, workspaceId);
    await db
      .update(topics)
      .set({ name: snapshot.name, description: snapshot.description, guide: snapshot.guide, removedAt: snapshot.removedAt ?? null, updatedAt: stamp, updatedBy: who.name })
      .where(eq(topics.id, entityId));
    title = snapshot.name;
    repoId = null;
  } else {
    current = await db
      .select()
      .from(repos)
      .where(and(eq(repos.id, entityId), eq(repos.workspaceId, workspaceId)))
      .get();
    if (!current) throw new Error("Project not found");
    const repoUrl = canonicalRepoUrl(snapshot.repoUrl);
    try {
      await db
        .update(repos)
        .set({
          name: snapshot.name,
          description: snapshot.description ?? null,
          repoUrl,
          repoKey: repoKey(repoUrl),
          // Undefined, in versions from before there was an answer, leaves the current one.
          mergeReleases: snapshot.mergeReleases,
          ...(repoUrl !== current.repoUrl && NEVER_CHECKED),
        })
        .where(eq(repos.id, entityId));
    } catch (error) {
      if (isRepoConflict(error)) {
        throw new Error("Another project already uses this repo");
      }
      throw error;
    }
    title = snapshot.name;
    repoId = entityId;
  }

  await recordRevision(db, {
    workspaceId,
    repoId,
    entityType,
    entityId,
    action: "restore",
    title,
    before: current,
    who,
  });
  return { entityType, entityId, mergeReleases: snapshot.mergeReleases };
}
