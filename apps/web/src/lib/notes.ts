import { and, count, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { TOPIC_LIMITS } from "@relay/shared";
import type { Db } from "../db";
import { notes, topics } from "../db/schema";
import { id, now } from "./ids";
import { recordRevision, type Who } from "./revisions";
import { matchesWords } from "./text-match";
import { liveTopic } from "./topics";

export type NoteRow = typeof notes.$inferSelect;
type Scope = "project" | "workspace";

// How many characters of note bodies the brief carries in full; the rest is listed by title.
export const NOTES_BUDGET = 4000;

export const TOPIC_FULL = `This topic has ${TOPIC_LIMITS.notes} notes, the most it can hold. Correct or remove an old note first.`;

// A removed topic's notes keep their rows, but nothing reaches them until the topic is restored.
const reachable = (db: Db, workspaceId: string) =>
  or(
    isNull(notes.topicId),
    inArray(
      notes.topicId,
      db.select({ id: topics.id }).from(topics).where(and(eq(topics.workspaceId, workspaceId), isNull(topics.removedAt))),
    ),
  );

export async function countTopicNotes(db: Db, topicId: string): Promise<number> {
  const [{ live }] = await db
    .select({ live: count() })
    .from(notes)
    .where(and(eq(notes.topicId, topicId), isNull(notes.removedAt)));
  return live;
}

/** Lists that show a topic order by this; it isn't a new version of the topic, so there is no revision. */
export async function touchTopics(db: Db, ...topicIds: Array<string | null | undefined>): Promise<void> {
  for (const topicId of new Set(topicIds)) {
    if (topicId) await db.update(topics).set({ updatedAt: now() }).where(eq(topics.id, topicId));
  }
}

// Refuses what a topic can't take. `joining` is a note that isn't among the topic's notes yet.
async function assertFitsTopic(db: Db, workspaceId: string, topicId: string, title: string, body: string, joining: boolean) {
  if (joining) await liveTopic(db, workspaceId, topicId);
  if (title.length > TOPIC_LIMITS.noteTitle) {
    throw new Error(`Invalid note: a topic note's title holds ${TOPIC_LIMITS.noteTitle} characters at most`);
  }
  if (body.length > TOPIC_LIMITS.noteBody) {
    throw new Error(
      `Invalid note: a topic note holds ${TOPIC_LIMITS.noteBody.toLocaleString("en-US")} characters at most. Split it into two notes.`,
    );
  }
  if (joining && (await countTopicNotes(db, topicId)) >= TOPIC_LIMITS.notes) throw new Error(TOPIC_FULL);
}

export async function saveNote(
  db: Db,
  workspaceId: string,
  userId: string,
  who: Who,
  input: { id?: string; title: string; body: string; projectId: string | null; topicId?: string | null; byAgent?: boolean },
): Promise<NoteRow> {
  if (input.id) {
    const old = await getNote(db, workspaceId, input.id);
    if (!old) throw new Error("Note not found");
    // With no topic named, the note stays where it is.
    const topicId = input.topicId || old.topicId;
    const moved = topicId !== old.topicId;
    const next = {
      title: input.title || old.title,
      body: input.body,
      topicId,
      projectId: moved ? null : old.projectId,
      updatedAt: now(),
      updatedBy: who.name,
    };
    if (topicId) await assertFitsTopic(db, workspaceId, topicId, next.title, next.body, moved);
    await recordRevision(db, {
      workspaceId,
      projectId: old.projectId,
      entityType: "note",
      entityId: old.id,
      action: "update",
      title: next.title,
      before: old,
      who,
    });
    await db.update(notes).set(next).where(eq(notes.id, old.id));
    await touchTopics(db, old.topicId, topicId);
    return { ...old, ...next };
  }
  if (!input.title) throw new Error("Title is required");
  const topicId = input.topicId || null;
  if (topicId) await assertFitsTopic(db, workspaceId, topicId, input.title, input.body, true);
  const created = now();
  const note: NoteRow = {
    id: id("note"),
    workspaceId,
    projectId: topicId ? null : input.projectId,
    topicId,
    title: input.title,
    body: input.body,
    createdByUserId: userId,
    agent: input.byAgent ? who.name : null,
    machine: who.machine,
    createdAt: created,
    updatedAt: created,
    updatedBy: who.name,
    removedAt: null,
  };
  await db.insert(notes).values(note);
  await recordRevision(db, {
    workspaceId,
    projectId: note.projectId,
    entityType: "note",
    entityId: note.id,
    action: "create",
    title: note.title,
    before: null,
    who,
  });
  await touchTopics(db, topicId);
  return note;
}

export async function getNote(db: Db, workspaceId: string, id: string): Promise<NoteRow | undefined> {
  return db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.workspaceId, workspaceId), isNull(notes.removedAt), reachable(db, workspaceId)))
    .get();
}

export async function removeNote(db: Db, workspaceId: string, id: string, who: Who, reason: string): Promise<void> {
  const old = await getNote(db, workspaceId, id);
  if (!old) throw new Error("Note not found");
  await recordRevision(db, {
    workspaceId,
    projectId: old.projectId,
    entityType: "note",
    entityId: old.id,
    action: "remove",
    title: old.title,
    before: old,
    who,
    reason,
  });
  await db.update(notes).set({ removedAt: now(), updatedAt: now(), updatedBy: who.name }).where(eq(notes.id, old.id));
  await touchTopics(db, old.topicId);
}

/**
 * Without a topic: the notes outside topics, which is what a project and the workspace show. Not sent until it is awaited,
 * so it can also go in a batch.
 */
export function listNotes(db: Db, workspaceId: string, projectId: string | null, opts: { removed?: boolean; topicId?: string } = {}) {
  const scope = projectId ? or(eq(notes.projectId, projectId), isNull(notes.projectId)) : isNull(notes.projectId);
  const where = opts.topicId
    ? and(eq(notes.topicId, opts.topicId), reachable(db, workspaceId))
    : and(isNull(notes.topicId), scope);
  const state = opts.removed ? isNotNull(notes.removedAt) : isNull(notes.removedAt);
  return db
    .select()
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), where, state))
    .orderBy(desc(notes.updatedAt));
}

export async function searchNotes(
  db: Db,
  workspaceId: string,
  projectId: string | null,
  query: string,
  topicId?: string,
): Promise<NoteRow[]> {
  // No project: search every live note in the workspace, so an agent can find a fact without knowing where it was filed.
  // Topic notes have no project, so a project's search takes them in with the workspace's.
  const scope = topicId
    ? eq(notes.topicId, topicId)
    : projectId
      ? or(eq(notes.projectId, projectId), isNull(notes.projectId))
      : undefined;
  const rows = await db
    .select()
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), scope, isNull(notes.removedAt), reachable(db, workspaceId)))
    .orderBy(desc(notes.updatedAt));
  return (
    rows
      .filter((n) => matchesWords(query, `${n.title}\n${n.body}`))
      // What was written about this work comes before general lessons; each group stays newest first.
      .sort((a, b) => Number(!!a.topicId) - Number(!!b.topicId))
      .slice(0, 20)
  );
}

export function notesForBrief(notes: NoteRow[], budget = NOTES_BUDGET) {
  const scopeOf = (note: NoteRow): Scope => (note.projectId ? "project" : "workspace");
  const ordered = [...notes].sort(
    (a, b) => Number(!!b.projectId) - Number(!!a.projectId) || b.updatedAt - a.updatedAt,
  );
  let left = budget;
  const full = [];
  const leftOut = [];
  for (const note of ordered) {
    if (note.body.length > left) {
      leftOut.push(note);
      continue;
    }
    left -= note.body.length;
    full.push({
      id: note.id,
      title: note.title,
      body: note.body,
      scope: scopeOf(note),
      agent: note.agent,
      machine: note.machine,
      updatedAt: note.updatedAt,
    });
  }
  return { index: leftOut.map((n) => ({ id: n.id, title: n.title, scope: scopeOf(n) })), full };
}
