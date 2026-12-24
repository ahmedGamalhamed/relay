import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  const json = async (res: Response) => (await res.json()) as any;
  const create = (name: string, extra: Record<string, unknown> = {}) =>
    relay.api("topics", { method: "POST", body: { name, description: "Search and AI answers", ...extra } });
  const list = async (query = "") => json(await relay.api(`topics${query}`));
  const history = async (id: string) => json(await relay.api(`revisions?entityType=topic&entityId=${id}`));
  const edit = (id: string, body: unknown) => relay.api(`topics/${id}`, { method: "PATCH", body });
  return { relay, json, create, list, history, edit };
}

async function refused(response: Promise<Response>, pattern: RegExp, status = 400) {
  const res = await response;
  const body = (await res.json()) as any;
  assert.equal(res.status, status, JSON.stringify(body));
  assert.match(body.error, pattern);
  return body.error as string;
}

test("a topic is created, listed with its note count, changed and kept in history", async () => {
  const { relay, json, create, list, history, edit } = await setup();
  const made = await create("seo");
  assert.equal(made.status, 201);
  const topic = await json(made);
  assert.equal(topic.name, "seo");
  assert.equal(topic.guide, "");
  const [listed] = await list();
  assert.equal(listed.name, "seo");
  assert.equal(listed.description, "Search and AI answers");
  assert.equal(listed.notes, 0);

  // Only live notes are counted.
  const insert = relay.sqlite.prepare(
    "INSERT INTO notes (id, workspace_id, topic_id, title, body, created_at, updated_at, removed_at) VALUES (?, ?, ?, 'a', 'b', 1, 1, ?)",
  );
  insert.run("note_live", topic.workspaceId, topic.id, null);
  insert.run("note_gone", topic.workspaceId, topic.id, 2);
  assert.equal((await list())[0].notes, 1);

  assert.equal((await edit(topic.id, { guide: "One lesson a note" })).status, 200);
  const [changed] = await list();
  assert.equal(changed.guide, "One lesson a note");
  assert.equal(changed.description, "Search and AI answers");
  const revisions = await history(topic.id);
  assert.deepEqual(revisions.map((r: any) => r.action), ["update", "create"]);
  assert.equal(revisions[0].snapshot.guide, "");
});

test("a name that isn't a valid skill name is refused with one that is", async () => {
  const { create, list } = await setup();
  for (const [name, suggestion] of [["SEO", "seo"], ["Game Development", "game-development"], ["--perf__tips--", "perf-tips"]]) {
    const error = await refused(create(name), /^Invalid topic name: use 1 to 64 lowercase letters, digits and single hyphens\./);
    assert.ok(error.includes(`Try "${suggestion}".`), error);
  }
  await refused(create("anthropic-skills"), /^Invalid topic name: that name is reserved$/);
  // A suggestion must itself be accepted: cut to length, and never the reserved name.
  const long = await refused(create("a".repeat(65)), /^Invalid topic name/);
  assert.ok(long.includes(`Try "${"a".repeat(64)}".`), long);
  assert.doesNotMatch(await refused(create("Anthropic Skills"), /^Invalid topic name/), /Try/);
  await refused(create("seo--x"), /Try "seo-x"/);
  assert.doesNotMatch(await refused(create("!!!"), /^Invalid topic name/), /Try/);
  assert.deepEqual(await list(), []);
});

test("description and guide have limits, and a new topic needs a description", async () => {
  const { json, create, edit, list } = await setup();
  await refused(create("seo", { description: "x".repeat(201) }), /^Invalid description: 200 characters at most$/);
  await refused(create("seo", { guide: "x".repeat(4001) }), /^Invalid guide: 4,000 characters at most$/);
  await refused(create("seo", { description: "  " }), /^Invalid topic: a new topic needs a description of what it covers and when to open it$/);
  const made = await create("seo", { description: "x".repeat(200), guide: "x".repeat(4000) });
  assert.equal(made.status, 201);
  const { id } = await json(made);
  await refused(edit(id, { description: "x".repeat(201) }), /200 characters/);
  await refused(edit(id, { guide: "x".repeat(4001) }), /4,000 characters/);
  // A topic can't be left without a description, and its guide can be cleared.
  assert.equal((await edit(id, { description: "", guide: "" })).status, 200);
  const [topic] = await list();
  assert.equal(topic.description, "x".repeat(200));
  assert.equal(topic.guide, "");
});

test("the 51st topic is refused and says what to do", async () => {
  const { relay, create } = await setup();
  const { workspace_id } = relay.sqlite.prepare("SELECT workspace_id FROM members").get() as any;
  const insert = relay.sqlite.prepare(
    "INSERT INTO topics (id, workspace_id, name, description, guide, created_at, updated_at) VALUES (?, ?, ?, 'd', '', 1, 1)",
  );
  for (let i = 0; i < 50; i++) insert.run(`top_${i}`, workspace_id, `topic-${i}`);
  const error = await refused(create("seo"), /50 topics/);
  assert.match(error, /remove one/);
  // Removing one makes room.
  assert.equal((await relay.api("topics/top_0", { method: "DELETE", body: {} })).status, 200);
  assert.equal((await create("seo")).status, 201);
});

test("restoring a removed topic can't take the workspace past 50", async () => {
  const { relay, json, create, list, history } = await setup();
  const { id, workspaceId } = await json(await create("seo"));
  await relay.api(`topics/${id}`, { method: "DELETE", body: {} });
  const insert = relay.sqlite.prepare(
    "INSERT INTO topics (id, workspace_id, name, description, guide, created_at, updated_at) VALUES (?, ?, ?, 'd', '', 1, 1)",
  );
  for (let i = 0; i < 50; i++) insert.run(`top_${i}`, workspaceId, `topic-${i}`);
  const [removal] = await history(id);
  await refused(relay.api(`revisions/${removal.id}/restore`, { method: "POST" }), /50 topics/);
  assert.deepEqual((await list("?removed=1")).map((t: any) => t.id), [id]);
  assert.equal((await list()).length, 50);
});

test("a change that isn't text is refused", async () => {
  const { json, create, edit, list } = await setup();
  const { id } = await json(await create("seo"));
  await refused(edit(id, { name: null }), /^Invalid name/);
  await refused(edit(id, { description: 5 }), /^Invalid description/);
  await refused(edit(id, { guide: 5 }), /^Invalid guide/);
  const [topic] = await list();
  assert.equal(topic.name, "seo");
  assert.equal(topic.guide, "");
});

test("saving a topic without changing it writes nothing", async () => {
  const { relay, history } = await setup();
  const { saveTopic } = await import("../apps/web/src/lib/topics.ts");
  const { getDb } = await import("../apps/web/src/db/index.ts");
  const db = await getDb(relay.env.DB as any);
  const member = relay.sqlite.prepare("SELECT workspace_id, user_id FROM members").get() as any;
  const save = () =>
    saveTopic(db, member.workspace_id, member.user_id, { name: "codex", machine: null }, { name: "seo", description: "Search", byAgent: true });
  const first = await save();
  relay.sqlite.prepare("UPDATE topics SET updated_at = 1").run();
  const again = await save();
  assert.equal(again.created, false);
  assert.equal(again.topic.updatedAt, 1);
  assert.equal((relay.sqlite.prepare("SELECT updated_at FROM topics").get() as any).updated_at, 1);
  assert.deepEqual((await history(first.topic.id)).map((r: any) => r.action), ["create"]);
});

test("a removed topic keeps its name, leaves the list and comes back on restore", async () => {
  const { relay, json, create, list, history } = await setup();
  const { id } = await json(await create("seo"));
  assert.equal((await relay.api(`topics/${id}`, { method: "DELETE", body: { reason: "Merged elsewhere" } })).status, 200);
  assert.deepEqual(await list(), []);
  assert.deepEqual((await list("?removed=1")).map((t: any) => t.id), [id]);
  await refused(create("seo"), /^Invalid topic name: a removed topic has this name\. Restore it instead\.$/);
  const other = await json(await create("performance"));
  await refused(relay.api(`topics/${other.id}`, { method: "PATCH", body: { name: "seo" } }), /Restore it instead/);

  const { saveTopic } = await import("../apps/web/src/lib/topics.ts");
  const { getDb } = await import("../apps/web/src/db/index.ts");
  const db = await getDb(relay.env.DB as any);
  const agent = saveTopic(db, other.workspaceId, other.createdByUserId, { name: "codex", machine: null }, { name: "seo", byAgent: true });
  await assert.rejects(agent, { message: "A person removed this topic. Ask them to restore it in the app." });

  const removal = (await history(id)).find((r: any) => r.action === "remove");
  assert.equal(removal.reason, "Merged elsewhere");
  assert.equal((await relay.api(`revisions/${removal.id}/restore`, { method: "POST" })).status, 200);
  assert.ok((await list()).some((t: any) => t.id === id));
  assert.equal((await history(id))[0].action, "restore");
});

test("renaming checks the rules and other topics' names", async () => {
  const { relay, json, create, list, history, edit } = await setup();
  const { id } = await json(await create("seo"));
  await create("performance");
  await refused(edit(id, { name: "performance" }), /^Invalid topic name: another topic has this name$/);
  await refused(edit(id, { name: "Search Engines" }), /Try "search-engines"/);
  // Creating in the app never changes a topic that is already there.
  await refused(create("seo", { description: "Other" }), /^Invalid topic name: another topic has this name$/);
  assert.equal((await edit(id, { name: "search" })).status, 200);
  const renamed = (await list()).find((t: any) => t.id === id);
  assert.equal(renamed.name, "search");
  assert.equal(renamed.description, "Search and AI answers");

  // Its old name has been taken since, so the version from before the rename can't come back.
  await create("seo");
  const [rename] = await history(id);
  await refused(relay.api(`revisions/${rename.id}/restore`, { method: "POST" }), /another topic has this name/);
});

test("two saves of the same new name make one topic", async () => {
  const { relay } = await setup();
  const { saveTopic } = await import("../apps/web/src/lib/topics.ts");
  const { getDb } = await import("../apps/web/src/db/index.ts");
  const db = await getDb(relay.env.DB as any);
  const member = relay.sqlite.prepare("SELECT workspace_id, user_id FROM members").get() as any;
  const save = () =>
    saveTopic(db, member.workspace_id, member.user_id, { name: "codex", machine: "laptop" }, { name: "seo", description: "Search", byAgent: true });
  const results = await Promise.all([save(), save()]);
  assert.deepEqual(results.map((r) => r.created).sort(), [false, true]);
  assert.equal(results[0].topic.id, results[1].topic.id);
  assert.equal((relay.sqlite.prepare("SELECT count(*) AS n FROM topics").get() as any).n, 1);
});

test("another workspace can't see, change or remove a topic", async () => {
  const { relay, json, create, list, history, edit } = await setup();
  const { id } = await json(await create("seo"));
  await edit(id, { guide: "Ours" });
  const [update] = await history(id);
  await relay.devSignIn("other@relay.local", "Other");
  assert.deepEqual(await list(), []);
  await refused(edit(id, { name: "mine" }), /^Topic not found$/, 404);
  await refused(relay.api(`topics/${id}`, { method: "DELETE", body: {} }), /^Topic not found$/, 404);
  await refused(relay.api(`revisions/${update.id}/restore`, { method: "POST" }), /not found/, 404);
  // Names are per workspace.
  assert.equal((await create("seo")).status, 201);
});
