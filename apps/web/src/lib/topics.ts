import { and, count, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { TOPIC_LIMITS, topicNameProblem } from "@relay/shared";
import type { Db } from "../db";
import { notes, topics } from "../db/schema";
import { id, now } from "./ids";
import { recordRevision, type Who } from "./revisions";

export type TopicRow = typeof topics.$inferSelect;

export const TOPICS_FULL = `This workspace has ${TOPIC_LIMITS.topics} topics, the most it can hold. Add to a topic that exists, or ask the person to remove one.`;
export const TOPIC_REMOVED = "A person removed this topic. Ask them to restore it in the app.";
const NAME_TAKEN = "Invalid topic name: another topic has this name";
const NAME_REMOVED = "Invalid topic name: a removed topic has this name. Restore it instead.";

// Removed topics too: a name stays with its topic, so restoring one never clashes.
const named = (db: Db, workspaceId: string, name: string) =>
  db
    .select()
    .from(topics)
    .where(and(eq(topics.workspaceId, workspaceId), eq(topics.name, name)))
    .get();

export async function liveTopic(db: Db, workspaceId: string, topicId: string): Promise<TopicRow> {
  const topic = await db
    .select()
    .from(topics)
    .where(and(eq(topics.id, topicId), eq(topics.workspaceId, workspaceId), isNull(topics.removedAt)))
    .get();
  if (!topic) throw new Error("Topic not found");
  return topic;
}

/** Refuses a name that a topic other than `topicId` holds. */
export async function assertNameFree(db: Db, workspaceId: string, name: string, topicId: string): Promise<void> {
  const other = await named(db, workspaceId, name);
  if (other && other.id !== topicId) throw new Error(other.removedAt ? NAME_REMOVED : NAME_TAKEN);
}

/** Refuses one more live topic in a full workspace, whether it is new or restored. */
export async function assertRoomForTopic(db: Db, workspaceId: string): Promise<void> {
  const [{ live }] = await db
    .select({ live: count() })
    .from(topics)
    .where(and(eq(topics.workspaceId, workspaceId), isNull(topics.removedAt)));
  if (live >= TOPIC_LIMITS.topics) throw new Error(TOPICS_FULL);
}

function assertName(name: string) {
  const problem = topicNameProblem(name);
  if (problem) throw new Error(problem);
}

function assertLengths(description: string | undefined, guide: string | undefined) {
  for (const [field, text] of [["description", description], ["guide", guide]] as const) {
    if (text && text.length > TOPIC_LIMITS[field]) {
      throw new Error(`Invalid ${field}: ${TOPIC_LIMITS[field].toLocaleString("en-US")} characters at most`);
    }
  }
}

function record(db: Db, action: "create" | "update" | "remove", topic: TopicRow, before: TopicRow | null, who: Who, reason?: string) {
  return recordRevision(db, {
    workspaceId: topic.workspaceId,
    projectId: null,
    entityType: "topic",
    entityId: topic.id,
    action,
    title: topic.name,
    before,
    who,
    reason,
  });
}

// Changes the fields sent. A topic always has a description, so an empty one keeps the old. Sending what is already
// there writes nothing: an agent repeating itself must not fill the history or reorder the list.
async function change(
  db: Db,
  old: TopicRow,
  who: Who,
  fields: { name?: string; description?: string; guide?: string },
): Promise<TopicRow> {
  const description = fields.description?.trim();
  assertLengths(description, fields.guide);
  const sent = {
    name: fields.name ?? old.name,
    description: description || old.description,
    guide: fields.guide ?? old.guide,
  };
  if (sent.name === old.name && sent.description === old.description && sent.guide === old.guide) return old;
  const next = { ...sent, updatedAt: now(), updatedBy: who.name };
  await record(db, "update", { ...old, ...next }, old, who);
  await db.update(topics).set(next).where(eq(topics.id, old.id));
  return { ...old, ...next };
}

export async function saveTopic(
  db: Db,
  workspaceId: string,
  userId: string,
  who: Who,
  input: { name: string; description?: string; guide?: string; byAgent?: boolean; createOnly?: boolean },
): Promise<{ topic: TopicRow; created: boolean }> {
  assertName(input.name);
  const update = async (old: TopicRow) => {
    if (old.removedAt) throw new Error(input.byAgent ? TOPIC_REMOVED : NAME_REMOVED);
    // The app's "new topic" form must not overwrite one that is there.
    if (input.createOnly) throw new Error(NAME_TAKEN);
    return { topic: await change(db, old, who, { description: input.description, guide: input.guide }), created: false };
  };

  const existing = await named(db, workspaceId, input.name);
  if (existing) return update(existing);

  const description = input.description?.trim();
  if (!description) throw new Error("Invalid topic: a new topic needs a description of what it covers and when to open it");
  assertLengths(description, input.guide);
  await assertRoomForTopic(db, workspaceId);

  const created = now();
  const topic: TopicRow = {
    id: id("top"),
    workspaceId,
    name: input.name,
    description,
    guide: input.guide ?? "",
    createdByUserId: userId,
    agent: input.byAgent ? who.name : null,
    machine: who.machine,
    createdAt: created,
    updatedAt: created,
    updatedBy: who.name,
    removedAt: null,
  };
  try {
    await db.insert(topics).values(topic);
  } catch (error) {
    // The unique index refused it: another call made this topic first.
    const first = await named(db, workspaceId, input.name);
    if (!first) throw error;
    return update(first);
  }
  await record(db, "create", topic, null, who);
  return { topic, created: true };
}

export async function updateTopic(
  db: Db,
  workspaceId: string,
  topicId: string,
  who: Who,
  fields: { name?: string; description?: string; guide?: string },
): Promise<TopicRow> {
  const old = await liveTopic(db, workspaceId, topicId);
  if (fields.name !== undefined && fields.name !== old.name) {
    assertName(fields.name);
    await assertNameFree(db, workspaceId, fields.name, old.id);
  }
  return change(db, old, who, fields);
}

export async function removeTopic(db: Db, workspaceId: string, topicId: string, who: Who, reason: string): Promise<void> {
  const old = await liveTopic(db, workspaceId, topicId);
  await record(db, "remove", old, old, who, reason);
  await db.update(topics).set({ removedAt: now(), updatedAt: now(), updatedBy: who.name }).where(eq(topics.id, old.id));
}

export async function getTopicByName(db: Db, workspaceId: string, name: string): Promise<TopicRow | undefined> {
  const topic = await named(db, workspaceId, name);
  return topic?.removedAt ? undefined : topic;
}

/** The live topics, most recently changed first, without counting their notes. */
export async function listTopicNames(db: Db, workspaceId: string): Promise<Array<{ id: string; name: string; description: string }>> {
  return db
    .select({ id: topics.id, name: topics.name, description: topics.description })
    .from(topics)
    .where(and(eq(topics.workspaceId, workspaceId), isNull(topics.removedAt)))
    .orderBy(desc(topics.updatedAt));
}

export async function listTopics(
  db: Db,
  workspaceId: string,
  opts: { removed?: boolean } = {},
): Promise<Array<TopicRow & { notes: number }>> {
  const state = opts.removed ? isNotNull(topics.removedAt) : isNull(topics.removedAt);
  const rows = await db
    .select()
    .from(topics)
    .where(and(eq(topics.workspaceId, workspaceId), state))
    .orderBy(desc(topics.updatedAt));
  const counts = await db
    .select({ topicId: notes.topicId, live: count() })
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), isNotNull(notes.topicId), isNull(notes.removedAt)))
    .groupBy(notes.topicId);
  const byTopic = new Map(counts.map((row) => [row.topicId, row.live]));
  return rows.map((topic) => ({ ...topic, notes: byTopic.get(topic.id) ?? 0 }));
}
