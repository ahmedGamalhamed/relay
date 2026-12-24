import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const { token } = await relay.token();
  const json = async (res: Response) => (await res.json()) as any;
  const project = relay.sqlite.prepare("SELECT id, workspace_id FROM projects").get() as any;
  const newTopic = async (name: string) =>
    json(await relay.api("topics", { method: "POST", body: { name, description: "Search and AI answers" } }));
  const topic = await newTopic("seo");
  const post = (body: Record<string, unknown>) =>
    relay.api("notes", { method: "POST", body: { title: "Titles lead with the search phrase", body: "Brand last", ...body } });
  const add = async (body: Record<string, unknown>) => {
    const res = await post(body);
    assert.equal(res.status, 201);
    return json(res);
  };
  const list = async (query = "") => json(await relay.api(`notes${query}`));
  const ids = async (query = "") => (await list(query)).map((n: any) => n.id);
  const patch = (id: string, body: unknown) => relay.api(`notes/${id}`, { method: "PATCH", body });
  const del = (id: string) => relay.api(`notes/${id}`, { method: "DELETE", body: {} });
  const history = async (id: string) => json(await relay.api(`revisions?entityType=note&entityId=${id}`));
  const restore = (revisionId: string) => relay.api(`revisions/${revisionId}/restore`, { method: "POST" });
  const row = (id: string) => relay.sqlite.prepare("SELECT * FROM notes WHERE id = ?").get(id) as any;
  const topicUpdatedAt = (id = topic.id) =>
    (relay.sqlite.prepare("SELECT updated_at FROM topics WHERE id = ?").get(id) as any).updated_at as number;
  const ageTopics = () => relay.sqlite.prepare("UPDATE topics SET updated_at = 1").run();
  // Notes added straight to the table, to fill a topic without 300 requests.
  const fill = (topicId: string, count: number) => {
    const insert = relay.sqlite.prepare(
      "INSERT INTO notes (id, workspace_id, topic_id, title, body, created_at, updated_at) VALUES (?, ?, ?, 'a', 'b', 1, 1)",
    );
    for (let i = 0; i < count; i++) insert.run(`note_fill_${topicId}_${i}`, project.workspace_id, topicId);
  };
  const saveProjectNote = async (extra: Record<string, unknown> = {}) => {
    const saved = await relay.call(token, "save_note", {
      title: "Run tests",
      body: "pnpm test",
      scope: "project",
      project: "app",
      ...extra,
    });
    assert.equal(saved.error, undefined);
    return saved.data;
  };
  // Moving has no route yet, so it goes through the library.
  const move = async (noteId: string, topicId: string) => {
    const { saveNote } = await import("../apps/web/src/lib/notes.ts");
    const { getDb } = await import("../apps/web/src/db/index.ts");
    const db = await getDb(relay.env.DB as any);
    const note = row(noteId);
    return saveNote(db, note.workspace_id, note.created_by_user_id, { name: "codex", machine: null }, {
      id: noteId,
      title: note.title,
      body: note.body,
      projectId: null,
      topicId,
    });
  };
  return {
    relay, token, json, project, topic, newTopic, post, add, list, ids, patch, del, history, restore,
    row, topicUpdatedAt, ageTopics, fill, saveProjectNote, move,
  };
}

async function refused(response: Promise<Response>, pattern: RegExp, status = 400) {
  const res = await response;
  const body = (await res.json()) as any;
  assert.equal(res.status, status, JSON.stringify(body));
  assert.match(body.error, pattern);
}

test("a topic's notes are listed under the topic and nowhere else", async () => {
  const { relay, json, project, topic, add, ids } = await setup();
  const note = await add({ topicId: topic.id, projectId: project.id });
  assert.equal(note.topicId, topic.id);
  assert.equal(note.projectId, null);
  assert.deepEqual(await ids(`?topicId=${topic.id}`), [note.id]);
  assert.deepEqual(await ids(), []);
  assert.deepEqual(await ids(`?projectId=${project.id}`), []);
  const [seo] = await json(await relay.api("topics"));
  assert.equal(seo.notes, 1);
});

test("a topic's removed notes are listed under the topic", async () => {
  const { topic, add, del, ids } = await setup();
  const note = await add({ topicId: topic.id });
  assert.equal((await del(note.id)).status, 200);
  assert.deepEqual(await ids(`?topicId=${topic.id}`), []);
  assert.deepEqual(await ids(`?topicId=${topic.id}&removed=1`), [note.id]);
  assert.deepEqual(await ids("?removed=1"), []);
});

test("adding, correcting, moving, removing and restoring a topic note mark the topic updated", async () => {
  const { topic, newTopic, add, patch, del, history, restore, move, ageTopics, topicUpdatedAt } = await setup();
  ageTopics();
  const note = await add({ topicId: topic.id });
  assert.ok(topicUpdatedAt() > 1);
  ageTopics();
  assert.equal((await patch(note.id, { body: "Brand at the end" })).status, 200);
  assert.ok(topicUpdatedAt() > 1);
  const other = await newTopic("performance");
  ageTopics();
  await move(note.id, other.id);
  assert.ok(topicUpdatedAt() > 1);
  assert.ok(topicUpdatedAt(other.id) > 1);
  ageTopics();
  assert.equal((await del(note.id)).status, 200);
  assert.ok(topicUpdatedAt(other.id) > 1);
  const [removal] = await history(note.id);
  ageTopics();
  assert.equal((await restore(removal.id)).status, 200);
  assert.ok(topicUpdatedAt(other.id) > 1);
});

test("open_project's notes leave topic notes out", async () => {
  const { relay, token, topic, add, saveProjectNote } = await setup();
  await saveProjectNote();
  await add({ topicId: topic.id });
  const opened = await relay.call(token, "open_project", { repoUrl: "https://github.com/acme/app.git" });
  assert.equal(opened.error, undefined);
  const notes = JSON.stringify(opened.data.notes);
  assert.ok(notes.includes("Run tests"), notes);
  assert.ok(!notes.includes("Titles lead"), notes);
});

test("topic notes have a size, a title and a count limit; other notes don't", async () => {
  const { topic, post, add, patch, row, fill } = await setup();
  const tooLong = /^Invalid note: a topic note holds 8,000 characters at most\. Split it into two notes\.$/;
  const longTitle = /^Invalid note: a topic note's title holds 160 characters at most$/;
  await refused(post({ topicId: topic.id, body: "x".repeat(8001) }), tooLong);
  await refused(post({ topicId: topic.id, title: "x".repeat(161) }), longTitle);
  const note = await add({ topicId: topic.id, title: "x".repeat(160), body: "x".repeat(8000) });
  await refused(patch(note.id, { body: "x".repeat(8001) }), tooLong);
  await refused(patch(note.id, { title: "x".repeat(161) }), longTitle);
  assert.equal(row(note.id).body.length, 8000);
  await add({ title: "x".repeat(161), body: "x".repeat(20000) });

  fill(topic.id, 299);
  const full = /^This topic has 300 notes, the most it can hold\. Correct or remove an old note first\.$/;
  await refused(post({ topicId: topic.id }), full);
  // A full topic's notes can still be corrected, and notes elsewhere are not counted.
  assert.equal((await patch(note.id, { body: "Shorter" })).status, 200);
  await add({});
});

test("a project note moves into a topic, and restoring the earlier version moves it back", async () => {
  const { project, topic, history, restore, row, move, saveProjectNote } = await setup();
  const saved = await saveProjectNote();
  const moved = await move(saved.id, topic.id);
  assert.equal(moved.topicId, topic.id);
  assert.equal(moved.projectId, null);
  assert.equal(row(saved.id).topic_id, topic.id);
  assert.equal(row(saved.id).project_id, null);
  const revisions = await history(saved.id);
  assert.deepEqual(revisions.map((r: any) => r.action), ["update", "create"]);
  assert.equal(revisions[0].projectId, project.id);
  assert.equal(revisions[0].snapshot.projectId, project.id);

  assert.equal((await restore(revisions[0].id)).status, 200);
  assert.equal(row(saved.id).project_id, project.id);
  assert.equal(row(saved.id).topic_id, null);

  // And the version from after the move takes it into the topic again.
  const [restored] = await history(saved.id);
  assert.equal((await restore(restored.id)).status, 200);
  assert.equal(row(saved.id).topic_id, topic.id);
  assert.equal(row(saved.id).project_id, null);
});

test("restoring a version from before topics, or from a project that is gone, keeps a sensible place", async () => {
  const { relay, topic, history, restore, row, move, patch, saveProjectNote } = await setup();
  const saved = await saveProjectNote();
  await move(saved.id, topic.id);
  const [update] = await history(saved.id);
  relay.sqlite.prepare("DELETE FROM projects").run();
  assert.equal((await restore(update.id)).status, 200);
  assert.equal(row(saved.id).topic_id, topic.id);
  assert.equal(row(saved.id).project_id, null);

  // A snapshot taken before notes had topics has no topicId at all.
  assert.equal((await patch(saved.id, { body: "changed" })).status, 200);
  const [latest] = await history(saved.id);
  const { topicId: _, ...old } = latest.snapshot;
  relay.sqlite.prepare("UPDATE revisions SET snapshot = ? WHERE id = ?").run(JSON.stringify({ ...old, projectId: null }), latest.id);
  assert.equal((await restore(latest.id)).status, 200);
  assert.equal(row(saved.id).topic_id, null);
  assert.equal(row(saved.id).body, "pnpm test");
});

test("a move into a full topic is refused and the note stays put", async () => {
  const { project, topic, history, row, move, fill, saveProjectNote } = await setup();
  const saved = await saveProjectNote();
  fill(topic.id, 300);
  await assert.rejects(move(saved.id, topic.id), /300 notes/);
  assert.equal(row(saved.id).project_id, project.id);
  assert.equal(row(saved.id).topic_id, null);
  assert.equal((await history(saved.id)).length, 1);
});

test("a move from one topic into a full one is refused and the note stays in its topic", async () => {
  const { topic, newTopic, add, history, row, move, fill } = await setup();
  const note = await add({ topicId: topic.id });
  const full = await newTopic("performance");
  fill(full.id, 300);
  await assert.rejects(move(note.id, full.id), /300 notes/);
  assert.equal(row(note.id).topic_id, topic.id);
  assert.equal((await history(note.id)).length, 1);
});

test("a move into a removed topic is refused and the note stays put", async () => {
  const { relay, project, topic, history, row, move, saveProjectNote } = await setup();
  const saved = await saveProjectNote();
  assert.equal((await relay.api(`topics/${topic.id}`, { method: "DELETE", body: {} })).status, 200);
  await assert.rejects(move(saved.id, topic.id), { message: "Topic not found" });
  assert.equal(row(saved.id).project_id, project.id);
  assert.equal(row(saved.id).topic_id, null);
  assert.equal((await history(saved.id)).length, 1);
});

test("restoring a removed note into a full topic is refused and it stays removed", async () => {
  const { topic, add, del, history, restore, row, fill } = await setup();
  const note = await add({ topicId: topic.id });
  assert.equal((await del(note.id)).status, 200);
  fill(topic.id, 300);
  const [removal] = await history(note.id);
  await refused(restore(removal.id), /^This topic has 300 notes, the most it can hold\./);
  assert.ok(row(note.id).removed_at);
  assert.equal((await history(note.id)).length, 2);
});

test("restoring a version that moves a note back into a topic that has filled is refused", async () => {
  const { topic, newTopic, add, history, restore, row, move, fill } = await setup();
  const note = await add({ topicId: topic.id });
  const other = await newTopic("performance");
  await move(note.id, other.id);
  fill(topic.id, 300);
  const [moved] = await history(note.id);
  await refused(restore(moved.id), /300 notes/);
  assert.equal(row(note.id).topic_id, other.id);
});

test("restoring never moves a note into a removed topic; only the text comes back", async () => {
  const { relay, topic, newTopic, add, history, restore, row, move, patch } = await setup();
  const note = await add({ topicId: topic.id, body: "first" });
  const other = await newTopic("performance");
  await move(note.id, other.id);
  assert.equal((await patch(note.id, { body: "second" })).status, 200);
  assert.equal((await relay.api(`topics/${topic.id}`, { method: "DELETE", body: {} })).status, 200);
  // The version from before the move, which was in the removed topic.
  const beforeMove = (await history(note.id)).find((r: any) => r.snapshot?.topicId === topic.id);
  assert.equal((await restore(beforeMove.id)).status, 200);
  assert.equal(row(note.id).topic_id, other.id);
  assert.equal(row(note.id).body, "first");
});

test("a move can't take a note past a topic note's size", async () => {
  const { project, topic, row, move, saveProjectNote } = await setup();
  const saved = await saveProjectNote({ body: "x".repeat(8001) });
  await assert.rejects(move(saved.id, topic.id), /8,000 characters/);
  assert.equal(row(saved.id).project_id, project.id);
});

test("a removed topic hides its notes, and restoring it brings them back", async () => {
  const { relay, token, json, topic, post, add, patch, del, ids, row } = await setup();
  const note = await add({ topicId: topic.id });
  assert.equal((await relay.api(`topics/${topic.id}`, { method: "DELETE", body: {} })).status, 200);
  await refused(patch(note.id, { body: "changed" }), /^Note not found$/, 404);
  await refused(del(note.id), /^Note not found$/, 404);
  await refused(post({ topicId: topic.id }), /^Topic not found$/, 404);
  const saved = await relay.call(token, "save_note", { id: note.id, title: "x", body: "y", scope: "workspace" });
  assert.equal(saved.error, "Note not found");
  assert.equal((await relay.call(token, "remove_note", { id: note.id, reason: "no" })).error, "Note not found");
  assert.deepEqual((await relay.call(token, "search_notes", { query: "Titles" })).data, []);
  assert.deepEqual((await relay.call(token, "search_notes", { query: "Titles", project: "app" })).data, []);
  assert.deepEqual(await ids(`?topicId=${topic.id}`), []);
  assert.equal(row(note.id).removed_at, null);
  assert.equal(row(note.id).body, "Brand last");

  const [removal] = await json(await relay.api(`revisions?entityType=topic&entityId=${topic.id}`));
  assert.equal((await relay.api(`revisions/${removal.id}/restore`, { method: "POST" })).status, 200);
  assert.deepEqual(await ids(`?topicId=${topic.id}`), [note.id]);
  assert.equal((await patch(note.id, { body: "changed" })).status, 200);
});

test("search finds topic notes after project and workspace notes", async () => {
  const { relay, token, topic, add, saveProjectNote } = await setup();
  const projectNote = await saveProjectNote({ body: "canonical URL per page" });
  // Added later, so newest-first alone would put it first.
  const topicNote = await add({ topicId: topic.id, body: "One canonical host" });
  relay.sqlite.prepare("UPDATE notes SET updated_at = 1 WHERE id = ?").run(projectNote.id);
  for (const args of [{ query: "canonical", project: "app" }, { query: "canonical" }]) {
    const found = await relay.call(token, "search_notes", args);
    assert.deepEqual(found.data.map((n: any) => n.id), [projectNote.id, topicNote.id]);
  }
});

test("searching inside one topic finds only its notes", async () => {
  const { relay, topic, newTopic, add, saveProjectNote } = await setup();
  await saveProjectNote({ body: "canonical URL per page" });
  const mine = await add({ topicId: topic.id, body: "One canonical host" });
  const other = await newTopic("performance");
  await add({ topicId: other.id, body: "canonical links cost nothing" });
  const { searchNotes, countTopicNotes } = await import("../apps/web/src/lib/notes.ts");
  const { getDb } = await import("../apps/web/src/db/index.ts");
  const db = await getDb(relay.env.DB as any);
  const found = await searchNotes(db, topic.workspaceId, null, "canonical", topic.id);
  assert.deepEqual(found.map((n) => n.id), [mine.id]);
  assert.equal(await countTopicNotes(db, topic.id), 1);
});

test("another workspace can't move a note into this topic or read its notes", async () => {
  const { relay, topic, post, add, ids, row, move } = await setup();
  const note = await add({ topicId: topic.id });
  await relay.devSignIn("other@relay.local", "Other");
  assert.deepEqual(await ids(`?topicId=${topic.id}`), []);
  await refused(post({ topicId: topic.id }), /^Topic not found$/, 404);
  const theirs = await add({});
  await assert.rejects(move(theirs.id, topic.id), { message: "Topic not found" });
  assert.equal(row(theirs.id).topic_id, null);
  assert.equal(row(note.id).topic_id, topic.id);
});

test("the app's lists name the person who wrote a row, and no one for an agent's", async () => {
  const { relay, token, json, topic, add, list } = await setup();
  const person = (relay.sqlite.prepare("SELECT name FROM users").get() as { name: string }).name;
  const note = await add({ topicId: topic.id });
  const corrected = await relay.call(token, "save_note", { id: note.id, title: note.title, body: "Brand goes last", scope: "topic", topic: "seo", agent: "codex" });
  assert.equal(corrected.error, undefined);
  const [listed] = await list(`?topicId=${topic.id}`);
  assert.equal(listed.createdBy, person);
  assert.notEqual(listed.updatedBy, person);
  assert.equal(listed.updatedBy, (relay.sqlite.prepare("SELECT updated_by FROM notes WHERE id = ?").get(note.id) as any).updated_by);

  await relay.call(token, "save_topic", { name: "performance", description: "Speed", agent: "codex" });
  const rows = await json(await relay.api("topics"));
  const byName = Object.fromEntries(rows.map((row: any) => [row.name, row]));
  assert.equal(byName.performance.createdBy, null);
  assert.equal(byName.seo.createdBy, person);

  // Someone who is gone has no name to show.
  relay.sqlite.prepare("UPDATE notes SET created_by_user_id = 'usr_gone' WHERE id = ?").run(note.id);
  assert.equal((await list(`?topicId=${topic.id}`))[0].createdBy, null);
});
