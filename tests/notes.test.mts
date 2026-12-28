import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  await relay.addProject();
  const { token } = await relay.token();
  const json = async (res: Response) => (await res.json()) as any;
  return { relay, token, json };
}

async function saveProjectNote(relay: any, token: string, extra: Record<string, unknown> = {}) {
  const saved = await relay.call(token, "save_note", {
    title: "Tests need migrations",
    body: "Run pnpm db:migrate:local first",
    scope: "project",
    project: "app",
    agent: "claude-code",
    machine: "laptop",
    ...extra,
  });
  assert.equal(saved.error, undefined);
  return saved.data;
}

test("an agent's note records who wrote it and where", async () => {
  const { relay, token, json } = await setup();
  const saved = await saveProjectNote(relay, token);
  assert.deepEqual(saved, { id: saved.id, title: "Tests need migrations", scope: "project" });
  const project = (await json(await relay.api("repos/app"))).repo ?? (await json(await relay.api("repos/app")));
  const list = await json(await relay.api(`notes?repoId=${project.id}`));
  const note = list.find((n: any) => n.id === saved.id);
  assert.equal(note.agent, "claude-code");
  assert.equal(note.machine, "laptop");
});

test("correcting a note keeps the old text", async () => {
  const { relay, token, json } = await setup();
  const saved = await saveProjectNote(relay, token);
  await saveProjectNote(relay, token, { id: saved.id, body: "Run pnpm db:migrate:local, then seed" });
  const history = await json(await relay.api(`revisions?entityType=note&entityId=${saved.id}`));
  assert.deepEqual(history.map((r: any) => r.action), ["update", "create"]);
  assert.equal(history[0].snapshot.body, "Run pnpm db:migrate:local first");
});

test("a removed note leaves the list and comes back on restore", async () => {
  const { relay, token, json } = await setup();
  const saved = await saveProjectNote(relay, token);
  const project = (await relay.sqlite.prepare("SELECT id FROM projects").get()) as any;
  const removed = await relay.call(token, "remove_note", { id: saved.id, reason: "Wrong" });
  assert.deepEqual(removed.data, { ok: true });
  const live = await json(await relay.api(`notes?repoId=${project.id}`));
  assert.ok(!live.some((n: any) => n.id === saved.id));
  const gone = await json(await relay.api(`notes?repoId=${project.id}&removed=1`));
  assert.ok(gone.some((n: any) => n.id === saved.id));
  const history = await json(await relay.api(`revisions?entityType=note&entityId=${saved.id}`));
  const removal = history.find((r: any) => r.action === "remove");
  assert.equal(removal.reason, "Wrong");
  await relay.api(`revisions/${removal.id}/restore`, { method: "POST" });
  const back = await json(await relay.api(`notes?repoId=${project.id}`));
  assert.ok(back.some((n: any) => n.id === saved.id));
});

test("search finds notes by body text, case-insensitive", async () => {
  const { relay, token } = await setup();
  const saved = await saveProjectNote(relay, token);
  const found = await relay.call(token, "search_notes", { query: "MIGRATE" });
  assert.deepEqual(found.data, [
    { id: saved.id, title: "Tests need migrations", body: "Run pnpm db:migrate:local first", scope: "project" },
  ]);
});

test("another workspace's note can't be changed or removed", async () => {
  const { relay, token } = await setup();
  const saved = await saveProjectNote(relay, token);
  await relay.devSignIn("other@relay.local", "Other");
  const other = (await relay.token()).token;
  const changed = await relay.call(other, "save_note", { id: saved.id, title: "x", body: "y", scope: "workspace" });
  assert.equal(changed.error, "Note not found");
  const removed = await relay.call(other, "remove_note", { id: saved.id, reason: "no" });
  assert.equal(removed.error, "Note not found");
});

test("a project note needs a project", async () => {
  const { relay, token } = await setup();
  const res = await relay.call(token, "save_note", { title: "a", body: "b", scope: "project" });
  assert.equal(res.error, "project is required for a project note");
});

test("people write notes through the API", async () => {
  const { relay, json } = await setup();
  const made = await json(await relay.api("notes", { method: "POST", body: { title: "Deploy", body: "Merge to main", repoId: null } }));
  await relay.api(`notes/${made.id}`, { method: "PATCH", body: { body: "Merge to main only" } });
  const list = await json(await relay.api("notes"));
  assert.equal(list[0].body, "Merge to main only");
  assert.equal(list[0].agent, null);
  const del = await relay.api(`notes/${made.id}`, { method: "DELETE", body: {} });
  assert.equal(del.status, 200);
  const history = await json(await relay.api(`revisions?entityType=note&entityId=${made.id}`));
  assert.equal(history[0].reason, "Removed in the app");
});

test("one note bigger than the budget doesn't crowd out the rest", async () => {
  const { notesForBrief } = await import("../apps/web/src/lib/notes.ts"); // after the relay support file sets up imports
  const note = (id: string, size: number, repoId: string | null = "p", updatedAt = 1) => ({
    id, workspaceId: "w", repoId, title: id, body: "x".repeat(size), createdByUserId: null,
    agent: null, machine: null, createdAt: 1, updatedAt, updatedBy: null, removedAt: null,
  });
  const brief = notesForBrief([note("big", 5000, "p", 3), note("mid", 300, "p", 2), note("small", 200, null, 1)]);
  assert.deepEqual(brief.index.map((n) => n.id), ["big"]); // only what `full` leaves out
  assert.deepEqual(brief.full.map((n) => n.id), ["mid", "small"]);
});

test("search finds a note by its words in any order, not only the exact phrase", async () => {
  const { relay, token } = await setup();
  const saved = await saveProjectNote(relay, token, { title: "How to run the tests", body: "pnpm test" });
  await saveProjectNote(relay, token, { title: "Deploys", body: "Merge to main to run a build" });
  const found = await relay.call(token, "search_notes", { query: "tests run" });
  assert.deepEqual(found.data.map((n: any) => n.id), [saved.id]);
});

test("a tab opened before the rename still saves and reads in its repo, with projectId", async () => {
  const { relay, json } = await setup();
  const { repo } = await json(await relay.api("repos/app"));
  for (const path of ["notes", "context", "rules"]) {
    const made = await json(await relay.api(path, { method: "POST", body: { title: "Old tab", body: "x", projectId: repo.id } }));
    assert.equal(made.repoId, repo.id, path);
  }
  const other = await json(await relay.api("repos", { method: "POST", body: { name: "Other" } }));
  for (const [repoId, title] of [[repo.id, "Here"], [other.id, "There"]]) await relay.api("work", { method: "POST", body: { repoId, type: "task", title } });
  // Each read answers the old name as it answers the new one, not as it answers neither.
  for (const path of ["notes", "context", "rules", "changes", "work", "brief"]) {
    const read = async (query: string) => json(await relay.api(`${path}${query}`));
    assert.deepEqual(await read(`?projectId=${repo.id}`), await read(`?repoId=${repo.id}`), path);
  }
});
