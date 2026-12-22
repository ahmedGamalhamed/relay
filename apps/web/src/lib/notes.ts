import { and, desc, eq, isNotNull, isNull, or } from "drizzle-orm";
import type { Db } from "../db";
import { notes } from "../db/schema";
import { id, now } from "./ids";
import { recordRevision, type Who } from "./revisions";
import { matchesWords } from "./text-match";

export type NoteRow = typeof notes.$inferSelect;
type Scope = "project" | "workspace";

// How many characters of note bodies the brief carries in full; the rest is listed by title.
export const NOTES_BUDGET = 4000;

export async function saveNote(
  db: Db,
  workspaceId: string,
  userId: string,
  who: Who,
  input: { id?: string; title: string; body: string; projectId: string | null; byAgent?: boolean },
): Promise<NoteRow> {
  if (input.id) {
    const old = await db
      .select()
      .from(notes)
      .where(and(eq(notes.id, input.id), eq(notes.workspaceId, workspaceId), isNull(notes.removedAt)))
      .get();
    if (!old) throw new Error("Note not found");
    const next = { title: input.title || old.title, body: input.body, updatedAt: now(), updatedBy: who.name };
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
    return { ...old, ...next };
  }
  if (!input.title) throw new Error("Title is required");
  const created = now();
  const note: NoteRow = {
    id: id("note"),
    workspaceId,
    projectId: input.projectId,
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
  return note;
}

export async function getNote(db: Db, workspaceId: string, id: string): Promise<NoteRow | undefined> {
  return db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.workspaceId, workspaceId), isNull(notes.removedAt)))
    .get();
}

export async function removeNote(db: Db, workspaceId: string, id: string, who: Who, reason: string): Promise<void> {
  const old = await db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.workspaceId, workspaceId), isNull(notes.removedAt)))
    .get();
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
}

/** Not sent until it is awaited, so it can also go in a batch. */
export function listNotes(db: Db, workspaceId: string, projectId: string | null, opts: { removed?: boolean } = {}) {
  const scope = projectId ? or(eq(notes.projectId, projectId), isNull(notes.projectId)) : isNull(notes.projectId);
  const state = opts.removed ? isNotNull(notes.removedAt) : isNull(notes.removedAt);
  return db
    .select()
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), scope, state))
    .orderBy(desc(notes.updatedAt));
}

export async function searchNotes(
  db: Db,
  workspaceId: string,
  projectId: string | null,
  query: string,
): Promise<NoteRow[]> {
  // No project: search every live note in the workspace, so an agent can find a fact without knowing where it was filed.
  const rows = projectId
    ? await listNotes(db, workspaceId, projectId)
    : await db
        .select()
        .from(notes)
        .where(and(eq(notes.workspaceId, workspaceId), isNull(notes.removedAt)))
        .orderBy(desc(notes.updatedAt));
  return rows.filter((n) => matchesWords(query, `${n.title}\n${n.body}`)).slice(0, 20);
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
