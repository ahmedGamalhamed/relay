import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  const json = async (res: Response) => (await res.json()) as any;
  return { relay, json };
}

test("editing a context page keeps the old version and restore brings it back", async () => {
  const { relay, json } = await setup();
  const page = await json(await relay.api("context", { method: "POST", body: { title: "Stack", body: "Stack: Astro" } }));
  await relay.api(`context/${page.id}`, { method: "PATCH", body: { body: "Stack: Next" } });
  const history = await json(await relay.api(`revisions?entityType=context&entityId=${page.id}`));
  assert.deepEqual(history.map((r: any) => r.action), ["update", "create"]);
  assert.equal(history[0].snapshot.body, "Stack: Astro");
  const restored = await relay.api(`revisions/${history[0].id}/restore`, { method: "POST" });
  assert.equal(restored.status, 200);
  assert.deepEqual(await json(restored), { ok: true, entityType: "context", entityId: page.id });
  const pages = await json(await relay.api("context"));
  assert.equal(pages.find((p: any) => p.id === page.id).body, "Stack: Astro");
  const after = await json(await relay.api(`revisions?entityType=context&entityId=${page.id}`));
  assert.equal(after[0].action, "restore");
  assert.equal(after[0].snapshot.body, "Stack: Next");
});

test("a create revision can't be restored", async () => {
  const { relay, json } = await setup();
  const page = await json(await relay.api("context", { method: "POST", body: { title: "Stack", body: "x" } }));
  const [create] = await json(await relay.api(`revisions?entityType=context&entityId=${page.id}`));
  const res = await relay.api(`revisions/${create.id}/restore`, { method: "POST" });
  assert.equal(res.status, 400);
  assert.equal((await json(res)).error, "Nothing to restore");
});

test("recent changes lists a project's edits, newest first", async () => {
  const { relay, json } = await setup();
  const project = await json(await relay.addProject());
  const page = await json(
    await relay.api("context", { method: "POST", body: { title: "Stack", body: "a", repoId: project.id } }),
  );
  await relay.api(`context/${page.id}`, { method: "PATCH", body: { body: "b" } });
  await relay.api("rules", { method: "POST", body: { title: "Test first", body: "Always", repoId: project.id } });
  const global = await json(await relay.api("rules", { method: "POST", body: { title: "Global rule", body: "x" } }));
  await relay.api(`rules/${global.id}`, { method: "PATCH", body: { body: "y" } });
  const changes = await json(await relay.api(`changes?repoId=${project.id}`));
  assert.deepEqual(changes.map((r: any) => r.title), ["Test first", "Stack", "Stack", "App"]);
  assert.ok(!changes.some((r: any) => r.title === "Global rule"));
});

test("another workspace's revision can't be restored", async () => {
  const { relay, json } = await setup();
  const page = await json(await relay.api("context", { method: "POST", body: { title: "Stack", body: "a" } }));
  await relay.api(`context/${page.id}`, { method: "PATCH", body: { body: "b" } });
  const [update] = await json(await relay.api(`revisions?entityType=context&entityId=${page.id}`));
  await relay.devSignIn("other@example.com", "Other");
  const res = await relay.api(`revisions/${update.id}/restore`, { method: "POST" });
  assert.equal(res.status, 404);
});

test("restoring a remove revision brings a note back, and a project's repo conflict is refused", async () => {
  const { relay, json } = await setup();
  const ws = relay.sqlite.prepare("SELECT id FROM workspaces").get() as { id: string };
  const snap = JSON.stringify({ id: "n1", title: "Plan", body: "Old", removedAt: null, projectId: null });
  relay.sqlite
    .prepare("INSERT INTO notes (id, workspace_id, title, body, created_at, updated_at, removed_at) VALUES ('n1', ?, 'Plan', 'New', 1, 1, 5)")
    .run(ws.id);
  relay.sqlite
    .prepare("INSERT INTO revisions (id, workspace_id, entity_type, entity_id, action, title, snapshot, changed_at) VALUES ('rev_n', ?, 'note', 'n1', 'remove', 'Plan', ?, 5)")
    .run(ws.id, snap);
  assert.equal((await relay.api("revisions/rev_n/restore", { method: "POST" })).status, 200);
  const note = relay.sqlite.prepare("SELECT * FROM notes WHERE id='n1'").get() as any;
  assert.equal(note.removed_at, null);
  assert.equal(note.body, "Old");

  const project = await json(await relay.addProject());
  relay.sqlite
    .prepare("INSERT INTO revisions (id, workspace_id, project_id, entity_type, entity_id, action, title, snapshot, changed_at) VALUES ('rev_p', ?, ?, 'project', ?, 'update', 'App', ?, 6)")
    .run(ws.id, project.id, project.id, JSON.stringify({ name: "App", repoUrl: "https://github.com/acme/other" }));
  relay.sqlite
    .prepare("INSERT INTO projects (id, workspace_id, name, slug, repo_url, repo_key, created_at) VALUES ('p2', ?, 'Other', 'other', 'https://github.com/acme/other', 'github.com/acme/other', 1)")
    .run(ws.id);
  const res = await relay.api("revisions/rev_p/restore", { method: "POST" });
  assert.equal(res.status, 409);
  assert.equal((await json(res)).error, "Another repo in Versolle already has this address");
});

test("a note removed before the rename returns to its repo", async () => {
  const { relay, json } = await setup();
  const repo = await json(await relay.addProject());
  const { workspace_id } = relay.sqlite.prepare("SELECT workspace_id FROM projects WHERE id = ?").get(repo.id) as { workspace_id: string };
  // The snapshot as it was saved before the code called a codebase a repo.
  const snapshot = JSON.stringify({ id: "n1", title: "Plan", body: "Old", removedAt: null, projectId: repo.id, topicId: null });
  relay.sqlite
    .prepare("INSERT INTO notes (id, workspace_id, title, body, created_at, updated_at, removed_at) VALUES ('n1', ?, 'Plan', 'New', 1, 1, 5)")
    .run(workspace_id);
  relay.sqlite
    .prepare("INSERT INTO revisions (id, workspace_id, entity_type, entity_id, action, title, snapshot, changed_at) VALUES ('rev_old', ?, 'note', 'n1', 'remove', 'Plan', ?, 5)")
    .run(workspace_id, snapshot);
  // The app reads it under the new name, to say whether a restore would move the note.
  const [old] = await json(await relay.api("revisions?entityType=note&entityId=n1"));
  assert.equal(old.snapshot.repoId, repo.id);
  assert.equal((await relay.api("revisions/rev_old/restore", { method: "POST" })).status, 200);
  const note = relay.sqlite.prepare("SELECT project_id FROM notes WHERE id = 'n1'").get() as { project_id: string | null };
  assert.equal(note.project_id, repo.id);
});

test("a new snapshot keeps the stored name projectId, which a Worker from before reads", async () => {
  const { relay, json } = await setup();
  const repo = await json(await relay.addProject());
  const note = await json(await relay.api("notes", { method: "POST", body: { title: "Plan", body: "a", repoId: repo.id } }));
  await relay.api(`notes/${note.id}`, { method: "PATCH", body: { body: "b" } });
  const { snapshot } = relay.sqlite.prepare("SELECT snapshot FROM revisions WHERE entity_id = ? AND action = 'update'").get(note.id) as { snapshot: string };
  assert.equal(JSON.parse(snapshot).projectId, repo.id);
  assert.ok(!snapshot.includes("repoId"), snapshot);
});
