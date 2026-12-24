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
  const addNote = async (topicName: string, title: string) => {
    const { id } = relay.sqlite.prepare("SELECT id FROM topics WHERE name = ?").get(topicName) as { id: string };
    const res = await relay.api("notes", { method: "POST", body: { topicId: id, title, body: `${title} in full` } });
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
