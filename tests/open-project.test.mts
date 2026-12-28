import assert from "node:assert/strict";
import { test } from "node:test";
import { startRelay } from "./support/relay.mts";

async function setup() {
  const relay = startRelay();
  await relay.devSignIn();
  const { token } = await relay.token();
  const json = async (res: Response) => (await res.json()) as any;
  const open = async (args: Record<string, unknown>) => {
    const res = await relay.call(token, "open_project", args);
    assert.equal(res.error, undefined);
    return res.data;
  };
  return { relay, token, json, open };
}

test("the first session in a repo creates its project, the second finds it", async () => {
  const { relay, json, open } = await setup();
  const first = await open({ repoUrl: "https://github.com/acme/shop" });
  assert.equal(first.created, true);
  assert.equal(first.project.slug, "shop");
  assert.ok(first.next);
  const second = await open({ repoUrl: "https://github.com/acme/shop" });
  assert.equal(second.created, false);
  assert.equal(second.project.slug, "shop");
  assert.equal((await json(await relay.api("projects"))).length, 1);
});

test("every form of the same remote opens the same project", async () => {
  const { open } = await setup();
  const first = await open({ repoUrl: "https://github.com/acme/app/" });
  for (const repoUrl of ["git@github.com:Acme/App.git", "ssh://git@github.com/acme/app"]) {
    const again = await open({ repoUrl });
    assert.equal(again.created, false);
    assert.equal(again.project.slug, first.project.slug);
  }
});

test("a project made in the app is adopted, not duplicated", async () => {
  const { relay, json, open } = await setup();
  await relay.api("projects", { method: "POST", body: { name: "Shop" } });
  const opened = await open({ repoUrl: "git@github.com:acme/shop.git" });
  assert.equal(opened.created, false);
  assert.equal(opened.project.slug, "shop");
  const read = await json(await relay.api("projects/shop"));
  assert.equal(read.project.repoUrl, "https://github.com/acme/shop");
  assert.equal((await json(await relay.api("projects"))).length, 1);
});

test("a folder with no remote isn't guessed", async () => {
  const { relay, json, open } = await setup();
  await relay.api("projects", { method: "POST", body: { name: "web" } });
  const asked = await open({ folder: "web" });
  assert.ok(asked.choose.some((p: any) => p.slug === "web"));
  assert.ok(asked.next);
  assert.equal((await json(await relay.api("projects"))).length, 1);
  const made = await open({ folder: "web", create: true });
  assert.equal(made.created, true);
  assert.equal((await json(await relay.api("projects"))).length, 2);
});

test("with no repo, as in a chat, every project is offered, and a new one only if none fits", async () => {
  const { relay, json, open } = await setup();
  await relay.addProject("acme/app");
  await relay.api("projects", { method: "POST", body: { name: "Notes" } });
  const asked = await open({});
  assert.deepEqual(asked.choose, [
    { slug: "app", name: "App", repoUrl: "https://github.com/acme/app" },
    { slug: "notes", name: "Notes", repoUrl: null },
  ]);
  assert.match(asked.next, /project set to one of these.*ask the person.*none fits.*create: true/s);
  assert.equal((await open({ project: "app" })).project.slug, "app");
  assert.equal((await json(await relay.api("projects"))).length, 2);
});

test("with no repo and no projects, the reply says so and how to make one", async () => {
  const { open } = await setup();
  const asked = await open({});
  assert.deepEqual(asked.choose, []);
  assert.match(asked.next, /no projects yet.*folder.*create: true/s);
  assert.doesNotMatch(asked.next, /one of these/);
});

test("an older duplicate keeps the repo", async () => {
  const { relay, open } = await setup();
  await relay.api("projects", { method: "POST", body: { name: "Seed" } });
  const ws = relay.sqlite.prepare("SELECT workspace_id FROM projects").get() as any;
  const insert = relay.sqlite.prepare(
    "INSERT INTO projects (id, workspace_id, name, slug, repo_url, repo_key, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
  );
  insert.run("prj_old", ws.workspace_id, "Old", "old", "https://github.com/acme/dup", 1000);
  insert.run("prj_new", ws.workspace_id, "New", "new", "https://github.com/acme/dup.git", 2000);
  const opened = await open({ repoUrl: "https://github.com/acme/dup" });
  assert.equal(opened.created, false);
  assert.equal(opened.project.slug, "old");
});

test("two people can't point projects at the same repo", async () => {
  const { relay } = await setup();
  await relay.api("projects", { method: "POST", body: { name: "One", repoUrl: "https://github.com/acme/one" } });
  await relay.api("projects", { method: "POST", body: { name: "Two" } });
  const res = await relay.api("projects/two", { method: "PATCH", body: { repoUrl: "git@github.com:acme/one.git" } });
  assert.equal(res.status, 409);
  const second = (await (await relay.api("projects/two")).json()) as any;
  assert.equal(second.project.repoUrl, null);
  const changes = (await (await relay.api(`changes?projectId=${second.project.id}`)).json()) as any[];
  assert.deepEqual(changes.map((c) => c.action), ["create"]);
});

test("only the unique index counts as a repo conflict", async () => {
  const { isRepoConflict } = await import("../apps/web/src/lib/repo-conflict.ts");
  const wrap = (cause: string) => new Error('Failed query: insert into "projects" ("repo_key") values (?)', { cause: new Error(cause) });
  assert.equal(isRepoConflict(wrap("UNIQUE constraint failed: projects.workspace_id, projects.repo_key")), true);
  assert.equal(isRepoConflict(wrap("NOT NULL constraint failed: projects.name")), false);
  assert.equal(isRepoConflict(wrap("D1_ERROR: network connection lost")), false);
});

test("the reply carries rules, notes and open work", async () => {
  const { relay, token, json, open } = await setup();
  const first = await open({ repoUrl: "https://github.com/acme/shop" });
  const projectId = (await json(await relay.api("projects/shop"))).project.id;
  await relay.api("rules", { method: "POST", body: { title: "No force push", body: "Never", projectId } });
  await relay.call(token, "save_note", { title: "Run tests", body: "pnpm test", scope: "project", project: "shop" });
  const made = await relay.call(token, "create_task", { project: "shop", title: "Build cart" });
  relay.sqlite.prepare("UPDATE work_items SET status = 'active' WHERE id = ?").run(made.data.id);
  const again = await open({ repoUrl: "https://github.com/acme/shop", machine: "laptop" });
  assert.equal(first.project.slug, again.project.slug);
  assert.ok(again.rules.some((r: any) => r.title === "No force push"));
  assert.ok(JSON.stringify(again.notes).includes("Run tests"));
  assert.ok(again.work.some((w: any) => w.title === "Build cart"));
  const row = relay.sqlite.prepare("SELECT machine FROM api_tokens").get() as any;
  assert.equal(row.machine, "laptop");
});

test("a scp-style remote is stored as an https address the GitHub tab can read", async () => {
  const { relay, json, open } = await setup();
  const { parseGithubRepo } = await import("../apps/web/src/lib/github-url.ts");
  const opened = await open({ repoUrl: "git@github.com:Acme/Shop.git" });
  assert.equal(opened.project.repoUrl, "https://github.com/Acme/Shop");
  assert.equal(opened.project.name, "Shop");
  assert.deepEqual(parseGithubRepo(opened.project.repoUrl), { owner: "Acme", repo: "Shop", fullName: "Acme/Shop" });
  const read = await json(await relay.api("projects/shop"));
  assert.equal(read.project.repoUrl, "https://github.com/Acme/Shop");
  const again = await open({ repoUrl: "https://github.com/acme/shop" });
  assert.equal(again.created, false);
});

test("a remote with a credential in it is stored without it", async () => {
  const { relay, token } = await setup();
  const opened = await relay.call(token, "open_project", { repoUrl: "https://x-access-token:SECRET@github.com/acme/secret.git" });
  assert.equal(opened.error, undefined);
  assert.ok(!JSON.stringify(opened.data).includes("SECRET"));
  assert.equal(opened.data.project.repoUrl, "https://github.com/acme/secret");
  const rows = relay.sqlite.prepare("SELECT repo_url, repo_key FROM projects").all() as any[];
  assert.ok(!JSON.stringify(rows).includes("SECRET"));
  const made = await relay.api("projects", { method: "POST", body: { name: "Other", repoUrl: "https://u:SECRET@github.com/acme/other.git" } });
  assert.ok(!JSON.stringify(await made.json()).includes("SECRET"));
  await relay.api("projects/other", { method: "PATCH", body: { repoUrl: "ssh://git:SECRET@github.com/acme/other2.git" } });
  assert.ok(!JSON.stringify(relay.sqlite.prepare("SELECT * FROM projects").all()).includes("SECRET"));
});

test("a project made before canonical urls still matches by its repo key", async () => {
  const { relay, open } = await setup();
  const first = await open({ repoUrl: "https://github.com/acme/legacy" });
  relay.sqlite.prepare("UPDATE projects SET repo_url = 'git@github.com:acme/legacy.git'").run();
  const again = await open({ repoUrl: "https://github.com/acme/legacy" });
  assert.equal(again.created, false);
  assert.equal(again.project.slug, first.project.slug);
});

test("a new project's reply names its context page", async () => {
  const { relay, open } = await setup();
  const first = await open({ repoUrl: "https://github.com/acme/fresh" });
  const page = relay.sqlite.prepare("SELECT id FROM context_pages WHERE project_id IS NOT NULL").get() as any;
  assert.ok(page.id);
  assert.ok(first.next.includes(`write_context id=${page.id}`), first.next);
  assert.ok(first.context.some((c: any) => c.id === page.id));
});

test("open_project says how many tickets are in Backlog, and lists none", async () => {
  const { relay, token, open } = await setup();
  await open({ repoUrl: "https://github.com/acme/shop" });
  assert.equal("backlog" in (await open({ project: "shop" })), false);
  for (const title of ["Dark mode", "Import"]) await relay.call(token, "create_work", { project: "shop", type: "task", title, status: "backlog" });
  const opened = await open({ project: "shop" });
  assert.equal(opened.backlog, 2);
  assert.deepEqual(opened.work, []);
});
