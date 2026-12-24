import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

const REFUSED = "This connection is read-only. Ask the person to connect with full access if you need to change something.";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token("full");
  const reader = (await relay.token("reader", "read")).token;
  const save = (args: Record<string, unknown>, as = token) => relay.call(as, "save_topic", args);
  const read = (args: Record<string, unknown>, as = token) => relay.call(as, "read_topic", args);
  const seo = () => save({ name: "seo", description: "Search and AI answers", guide: "One lesson a note", agent: "codex", machine: "laptop" });
  // Lessons go into a topic through the app until agents can save them.
  const addNote = async (topicName: string, title: string, body = `${title} in full`) => {
    const { id } = relay.sqlite.prepare("SELECT id FROM topics WHERE name = ?").get(topicName) as { id: string };
    const res = await relay.api("notes", { method: "POST", body: { topicId: id, title, body } });
    return ((await res.json()) as any).id as string;
  };
  return { relay, token, reader, save, read, seo, addNote };
}

test("an agent creates a topic, sees it listed and reads it back", async () => {
  const { relay, token, read, seo } = await setup();
  assert.deepEqual((await seo()).data, { name: "seo", description: "Search and AI answers", created: true });
  assert.deepEqual((await relay.call(token, "list_topics")).data, [{ name: "seo", description: "Search and AI answers", notes: 0 }]);
  assert.deepEqual((await read({ topic: "seo" })).data, {
    name: "seo", description: "Search and AI answers", guide: "One lesson a note", notes: [], titles: [],
  });
  const row = relay.sqlite.prepare("SELECT agent, machine FROM topics").get() as any;
  assert.deepEqual([row.agent, row.machine], ["codex", "laptop"]);
});

test("a topic's notes are read newest first, and by id", async () => {
  const { relay, token, read, seo, addNote } = await setup();
  await seo();
  const old = await addNote("seo", "Old");
  const fresh = await addNote("seo", "New");
  relay.sqlite.prepare("UPDATE notes SET updated_at = 1 WHERE id = ?").run(old);
  assert.equal((await relay.call(token, "list_topics")).data[0].notes, 2);
  assert.deepEqual((await read({ topic: "seo" })).data.notes, [
    { id: fresh, title: "New", body: "New in full" },
    { id: old, title: "Old", body: "Old in full" },
  ]);
  assert.deepEqual((await read({ topic: "seo", offset: 1 })).data, { notes: [{ id: old, title: "Old", body: "Old in full" }], titles: [] });
  assert.deepEqual((await read({ topic: "seo", ids: [old, "note_gone"] })).data, {
    notes: [{ id: old, title: "Old", body: "Old in full" }],
    missing: ["note_gone"],
  });
});

test("read_topic with ids sends long notes in full only up to its budget", async () => {
  const { read, seo, addNote } = await setup();
  await seo();
  const ids: string[] = [];
  for (const title of ["One", "Two", "Three"]) ids.push(await addNote("seo", title, "x".repeat(8000)));
  const { data } = await read({ topic: "seo", ids: [...ids, ids[0]] });
  assert.deepEqual(data.notes.map((note: any) => note.id), ids.slice(0, 2));
  assert.deepEqual(data.titles, [{ id: ids[2], title: "Three" }]);
});

test("save_topic changes only the fields it was sent", async () => {
  const { save, read, seo } = await setup();
  await seo();
  assert.deepEqual((await save({ name: "seo", guide: "New guide" })).data, { name: "seo", description: "Search and AI answers", created: false });
  const { data } = await read({ topic: "seo" });
  assert.deepEqual([data.description, data.guide], ["Search and AI answers", "New guide"]);
});

test("save_topic can't bring back a topic a person removed", async () => {
  const { relay, token, save, read, seo } = await setup();
  await seo();
  const { id } = relay.sqlite.prepare("SELECT id FROM topics").get() as { id: string };
  assert.equal((await relay.api(`topics/${id}`, { method: "DELETE", body: {} })).status, 200);
  assert.match((await save({ name: "seo", description: "x" })).error!, /A person removed this topic/);
  const { error } = await read({ topic: "seo" });
  assert.match(error!, /^Topic not found\./);
  assert.doesNotMatch(error!, /seo/);
  assert.deepEqual((await relay.call(token, "list_topics")).data, []);
});

test("an argument of the wrong type is refused, not ignored", async () => {
  const { save, read, seo } = await setup();
  await seo();
  for (const ids of ["note_x", [1]]) {
    assert.equal((await read({ topic: "seo", ids })).error, "Invalid ids: send a list of note ids");
  }
  assert.equal((await save({ name: "seo", description: 5 })).error, "Invalid description: send it as text");
  assert.equal((await save({ name: "seo", guide: ["New guide"] })).error, "Invalid guide: send it as text");
  // Some clients send null for the optional fields they don't use.
  assert.equal((await read({ topic: "seo", ids: null })).data?.name, "seo");
  assert.deepEqual((await save({ name: "seo", description: null, guide: null })).data, {
    name: "seo", description: "Search and AI answers", created: false,
  });
  assert.deepEqual((await read({ topic: "seo", ids: [] })).data, { notes: [] });
});

test("a wrong topic name lists the ones that exist", async () => {
  const { reader, save, read, seo } = await setup();
  const none = "Topic not found. This workspace has no topics yet.";
  assert.equal((await read({ topic: "seo" })).error, `${none} save_topic creates one.`);
  assert.equal((await read({ topic: "seo" }, reader)).error, none);
  await seo();
  await save({ name: "performance", description: "Speed" });
  const error = (await read({ topic: "seoo" })).error!;
  assert.match(error, /^Topic not found\. This workspace has: /);
  assert.deepEqual(error.split(": ")[1].split(", ").sort(), ["performance", "seo"]);
});

test("another workspace's topics are not found and not named", async () => {
  const { relay, seo, read } = await setup();
  await seo();
  await relay.devSignIn("other@relay.local", "Other");
  const { token } = await relay.token("theirs");
  assert.deepEqual((await relay.call(token, "list_topics")).data, []);
  assert.equal((await read({ topic: "seo" }, token)).error, "Topic not found. This workspace has no topics yet. save_topic creates one.");
});

test("a pasted app link works as the topic", async () => {
  const { read, seo } = await setup();
  await seo();
  assert.equal((await read({ topic: "https://relay.test/app/topics/seo" })).data?.name, "seo");
});

test("a read-only connection lists and reads topics and can't save one", async () => {
  const { relay, reader, save, read, seo } = await setup();
  await seo();
  assert.equal((await relay.call(reader, "list_topics")).data.length, 1);
  assert.equal((await read({ topic: "seo" }, reader)).data.name, "seo");
  assert.equal((await save({ name: "seo", description: "Changed" }, reader)).error, REFUSED);
});

// A project, the seo topic, and save_note and search_notes as an agent calls them.
async function lessons() {
  const base = await setup();
  const { relay, token, seo } = base;
  await relay.addProject();
  await seo();
  const note = (args: Record<string, unknown>) => relay.call(token, "save_note", args);
  const search = (args: Record<string, unknown>, as = token) => relay.call(as, "search_notes", args);
  const open = async (as = token) => (await relay.call(as, "open_project", { repoUrl: "https://github.com/acme/app.git" })).data;
  const lesson = { title: "Titles lead with the search phrase", body: "Seen on the pricing page", scope: "topic", topic: "seo" };
  return { ...base, note, search, open, lesson };
}

test("an agent files a lesson in a topic and reads it back", async () => {
  const { relay, token, read, note, lesson } = await lessons();
  const { data } = await note(lesson);
  assert.deepEqual(data, { id: data.id, title: lesson.title, scope: "topic", topic: "seo" });
  assert.equal((await read({ topic: "seo" })).data.notes[0].title, lesson.title);
  assert.equal((await relay.call(token, "list_topics")).data[0].notes, 1);
});

test("scope topic needs a topic that exists", async () => {
  const { relay, token, note, lesson } = await lessons();
  for (const topic of [undefined, null]) {
    assert.equal((await note({ ...lesson, topic })).error, "topic is required for a topic note");
  }
  assert.equal((await note({ ...lesson, topic: "nope" })).error, "Topic not found. This workspace has: seo");
  assert.deepEqual((await relay.call(token, "list_topics")).data[0].notes, 0);
});

test("another workspace can't file a note in this topic, or move this one's note", async () => {
  const { relay, read, note, lesson } = await lessons();
  const { id } = (await note(lesson)).data;
  await relay.devSignIn("other@relay.local", "Other");
  const other = (await relay.token("theirs")).token;
  assert.match((await relay.call(other, "save_note", lesson)).error!, /^Topic not found\./);
  await relay.call(other, "save_topic", { name: "seo", description: "Theirs" });
  assert.equal((await relay.call(other, "save_note", { ...lesson, id, body: "x" })).error, "Note not found");
  assert.equal((await read({ topic: "seo" })).data.notes[0].body, lesson.body);
});

test("a workspace note moves into a topic with save_note", async () => {
  const { note, search, open, lesson } = await lessons();
  const { id } = (await note({ title: "Canonical", body: "One host", scope: "workspace" })).data;
  assert.ok(JSON.stringify((await open()).notes).includes("Canonical"));
  assert.deepEqual((await note({ ...lesson, id, title: "Canonical", body: "rewritten" })).data, {
    id, title: "Canonical", scope: "topic", topic: "seo",
  });
  assert.deepEqual((await search({ query: "rewritten", topic: "seo" })).data, [
    { id, title: "Canonical", body: "rewritten", scope: "topic", topic: "seo" },
  ]);
  assert.ok(!JSON.stringify((await open()).notes).includes("Canonical"));
});

test("correcting a topic note the old way leaves it in its topic", async () => {
  const { read, note, lesson } = await lessons();
  const { id } = (await note(lesson)).data;
  for (const old of [{ scope: "project", project: "app" }, { scope: "workspace", topic: null }]) {
    assert.deepEqual((await note({ id, title: lesson.title, body: "fixed", ...old })).data, {
      id, title: lesson.title, scope: "topic", topic: "seo",
    });
  }
  assert.equal((await read({ topic: "seo" })).data.notes[0].body, "fixed");
});

test("search_notes with a topic searches only that topic", async () => {
  const { reader, save, note, search, lesson } = await lessons();
  await save({ name: "performance", description: "Speed" });
  const mine = (await note(lesson)).data.id;
  await note({ ...lesson, topic: "performance" });
  await note({ title: lesson.title, body: lesson.body, scope: "project", project: "app" });
  const ids = async (args: Record<string, unknown>, as?: string) => (await search(args, as)).data.map((found: any) => found.id);
  assert.deepEqual(await ids({ query: "pricing", topic: "seo" }), [mine]);
  assert.deepEqual(await ids({ query: "pricing", topic: "https://relay.test/app/topics/seo" }, reader), [mine]);
  assert.equal((await ids({ query: "pricing", topic: null })).length, 3);
  assert.match((await search({ query: "pricing", topic: "nope" })).error!, /^Topic not found\. This workspace has: /);
});

test("open_project lists topics by name and description, not their notes", async () => {
  const { reader, note, open, lesson } = await lessons();
  await note(lesson);
  const data = await open();
  assert.deepEqual(data.topics, [{ name: "seo", description: "Search and AI answers" }]);
  assert.ok(!JSON.stringify(data).includes(lesson.body));
  assert.deepEqual((await open(reader)).topics, data.topics);
});

test("open_project with no topics has an empty list", async () => {
  const { relay, token } = await setup();
  const { data } = await relay.call(token, "open_project", { repoUrl: "https://github.com/acme/app.git" });
  assert.deepEqual(data.topics, []);
});
