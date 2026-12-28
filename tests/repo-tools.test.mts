// The agent tools with team, repo and column, and every call from before they had them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { samsTeams } from "./support/teams.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");

/** Sam's workspace with a second team, Design (DES), and the repos app (acme/app) and site, both of the first team. */
async function setup() {
  const made = await samsTeams();
  const { done, all, relay, token } = made;
  await done("teams", "POST", { name: "Design" });
  const site = (await done("repos", "POST", { name: "Site" })).id as string;
  const error = async (name: string, args: Record<string, unknown>) => (await made.call(name, args)).error;
  const column = async (team: string, name: string, status: string) => (await done(`teams/${team}/columns`, "POST", { name, status })).id as string;
  const repoOf = (id: string) => all("SELECT p.slug FROM work_items w LEFT JOIN projects p ON p.id = w.project_id WHERE w.id = ?", id)[0].slug;
  /** All that a change of a ticket writes. */
  const stored = () => ["work_items", "former_numbers", "activity", "teams", "sessions"].map((table) => all(`SELECT * FROM ${table} ORDER BY rowid`));
  const tools = async (by = token) => (await relay.mcp(by, "tools/list")).body.result.tools as any[];
  const report = async (over: Record<string, unknown>) => {
    const body = JSON.stringify({ v: "0.2.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: Date.now(), ...over });
    const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }), "agent/report");
    assert.equal(res.status, 200);
  };
  return { ...made, site, error, column, repoOf, stored, tools, report };
}
const FIRST = "Sam's workspace";
const ONLY_A_PERSON = "Nothing was saved: only a person can change or remove a ticket's repo, in the app.";

test("every call from before the change still works", async () => {
  const { ok, error, all, app } = await setup();
  for (const project of ["app", app, "https://relay.test/app/projects/app"]) {
    const made = await ok("create_work", { project, type: "task", title: "Search", status: "next" });
    assert.deepEqual(made, { id: made.id, number: made.number, status: "next", team: FIRST, repo: "app" });
    assert.ok((await ok("list_work", { project })).work.some((item: any) => item.id === made.id && item.repo === "app" && !("project" in item)));
  }
  for (const [name, type] of [["create_issue", "issue"], ["create_task", "task"], ["capture_idea", "idea"]]) {
    const { id } = await ok(name, { project: "site", title: name });
    assert.deepEqual(all("SELECT type FROM work_items WHERE id = ?", id), [{ type }]);
  }
  assert.equal((await ok("list_work", { project: "site" })).work.length, 3);

  const note = await ok("save_note", { title: "Tests", body: "pnpm test", scope: "project", project: "app" });
  assert.deepEqual(note, { id: note.id, title: "Tests", scope: "project" });
  assert.deepEqual(await ok("search_notes", { query: "tests", project: "app" }), [{ id: note.id, title: "Tests", body: "pnpm test", scope: "repo" }]);
  assert.deepEqual(await ok("search_notes", { query: "tests", project: "site" }), []);
  const page = await ok("write_context", { title: "Stack", body: "Astro", scope: "project", project: "app" });
  assert.deepEqual(page, { id: page.id, title: "Stack", scope: "project" });
  const rule = await ok("add_rule", { title: "Style", body: "Plain words", scope: "project", project: "app" });
  assert.deepEqual(rule, { id: rule.id, title: "Style", scope: "project" });
  const brief = await ok("get_workspace_brief", { project: "app" });
  assert.ok(brief.context.some((one: any) => one.title === "Stack") && brief.rules.some((one: any) => one.title === "Style"));
  assert.equal((await ok("get_workspace_brief", { project: "site" })).rules.some((one: any) => one.title === "Style"), false);
  for (const [name, what] of [["save_note", "note"], ["write_context", "page"], ["add_rule", "rule"]]) {
    assert.equal(await error(name, { title: "T", body: "b", scope: "project" }), `project is required for a project ${what}`);
  }

  assert.deepEqual(await ok("update_project", { project: "site", name: "Pages", description: "Ours" }), { slug: "site", name: "Pages", repoUrl: null });
  assert.deepEqual(await ok("create_project", { name: "Shop" }), { slug: "shop", name: "Shop", repoUrl: null });
  assert.deepEqual(await ok("list_projects", {}), [
    { slug: "app", name: "App", repoUrl: "https://github.com/acme/app" },
    { slug: "site", name: "Pages", repoUrl: null },
    { slug: "shop", name: "Shop", repoUrl: null },
  ]);
  const opened = await ok("open_project", { repoUrl: "git@github.com:acme/app.git" });
  assert.deepEqual([opened.project, opened.created], [{ slug: "app", name: "App", repoUrl: "https://github.com/acme/app" }, false]);
  assert.equal((await ok("open_project", { project: "site" })).project.name, "Pages");
  const made = await ok("open_project", { folder: "tools", create: true });
  assert.deepEqual([made.project.slug, made.created], ["tools", true]);
  assert.equal((await ok("open_project", { folder: "other" })).choose.length, 4);
});

test("a tool that never took project still ignores it", async () => {
  const { ok, ticket, repoOf } = await setup();
  const { id } = await ticket("Search", { repoId: null, team: "SAM" });
  await ok("claim_work", { id, project: "app" });
  await ok("update_work", { id, project: "site", title: "Find" });
  assert.equal(repoOf(id), null);
});

test("repo and scope repo do what project did, and the reply uses the word of the call", async () => {
  const { ok, error } = await setup();
  const note = await ok("save_note", { title: "Tests", body: "pnpm test", scope: "repo", repo: "git@github.com:acme/app.git" });
  assert.equal(note.scope, "repo");
  assert.equal((await ok("search_notes", { query: "tests", repo: "app" })).length, 1);
  assert.equal((await ok("search_notes", { query: "tests", repo: "site" })).length, 0);
  assert.equal((await ok("write_context", { title: "Stack", body: "Astro", scope: "repo", repo: "app" })).scope, "repo");
  assert.equal((await ok("add_rule", { title: "Style", body: "Plain", scope: "repo", repo: "app" })).scope, "repo");
  assert.ok((await ok("get_workspace_brief", { repo: "https://relay.test/app/repos/app" })).rules.some((one: any) => one.title === "Style"));
  assert.equal((await ok("open_project", { repo: "site" })).project.slug, "site");
  for (const [name, what] of [["save_note", "note"], ["write_context", "page"], ["add_rule", "rule"]]) {
    assert.equal(await error(name, { title: "T", body: "b", scope: "repo" }), `repo is required for a repo ${what}`);
    assert.equal(await error(name, { title: "T", body: "b", scope: "repo", repo: "nope" }), "Repo not found");
  }
  // Some clients fill in what they don't use. The new name counts when both are there.
  assert.equal((await ok("create_work", { type: "task", title: "T", repo: "site", project: "app" })).repo, "site");
  assert.equal((await ok("create_work", { type: "task", title: "T", repo: null, project: "app" })).repo, "app");
});

test("a git address names only the repo that has it, not one that is called the same", async () => {
  const { ok, error, done, ticket, stored, repoOf, all } = await setup();
  await done("repos", "POST", { name: "Docs" });
  const { id } = await ticket("Search", { repoId: null, team: "SAM" });
  const repos = () => all("SELECT * FROM projects ORDER BY id");
  const before = [stored(), repos()];
  const repo = "git@github.com:stranger/docs.git";
  for (const [name, args] of [["claim_work", { id }], ["update_work", { id }], ["create_work", { type: "task", title: "T" }], ["update_repo", { name: "Theirs" }]] as const) {
    assert.equal(await error(name, { ...args, repo }), "Repo not found", name);
    assert.deepEqual([stored(), repos()], before, name);
  }
  // open_project gives the address to the one that was added by hand, and from then on it names it.
  assert.equal((await ok("open_project", { repoUrl: repo })).project.slug, "docs");
  await ok("claim_work", { id, repo: "https://github.com/stranger/docs" });
  assert.equal(repoOf(id), "docs");
  // Rows from before repo_key have only the address.
  all("UPDATE projects SET repo_key = NULL");
  assert.equal((await ok("create_work", { type: "task", title: "T", repo })).repo, "docs");
});

test("a reply says repo to a call without scope project", async () => {
  const { ok } = await setup();
  const { id } = await ok("save_note", { title: "Tests", body: "pnpm test", scope: "project", project: "app" });
  assert.equal((await ok("search_notes", { query: "tests" }))[0].scope, "repo");
  assert.equal((await ok("open_project", { project: "app" })).notes.full[0].scope, "repo");
  await ok("save_note", { id, title: "Tests", body: "x".repeat(5000), scope: "repo", repo: "app" });
  assert.equal((await ok("open_project", { project: "app" })).notes.index[0].scope, "repo");
  const page = await ok("write_context", { title: "Stack", body: "Astro", scope: "repo", repo: "app" });
  assert.equal((await ok("write_context", { id: page.id, edits: [{ oldText: "Astro", newText: "Astro 5" }] })).scope, "repo");
  await ok("create_work", { type: "task", title: "T", repo: "app", status: "next" });
  const [row] = (await ok("get_now", {})).next.work;
  assert.deepEqual([row.repo, "project" in row], ["app", false]);
});

test("create_work says which team, number and repo the ticket got", async () => {
  const { ok, error } = await setup();
  const plain = await ok("create_work", { type: "task", title: "Logo", team: "Design" });
  assert.deepEqual(plain, { id: plain.id, number: "DES-1", status: "inbox", team: "Design", note: "No repo is linked." });
  const child = await ok("create_work", { type: "task", title: "Colours", parentId: "DES-1", repo: "app" });
  assert.deepEqual([child.number, child.repo, "note" in child], ["DES-2", "app", false]);
  const follow = await ok("create_work", { type: "task", title: "Dark one", followsId: "DES-2" });
  assert.deepEqual([follow.number, follow.repo], ["DES-3", "app"]);
  assert.deepEqual(await ok("create_work", { type: "task", title: "dark ONE", followsId: "DES-2" }), { ...follow, existing: true });
  assert.equal(await error("create_work", { type: "task", title: "T", repo: "nope" }), "Repo not found");
  assert.match((await error("create_work", { type: "task", title: "T" }))!, /^Invalid team: this workspace has SAM .*DES \(Design\)\. Say which one\.$/);
});

test("a follow-up is a duplicate only in the same repo, or the same team without one", async () => {
  const { ok } = await setup();
  const { id: source } = await ok("create_work", { type: "task", title: "Sign-in", repo: "app" });
  const { id: bare } = await ok("create_work", { type: "task", title: "Launch", team: "SAM" });
  const file = async (args: Record<string, unknown>) => {
    const { number, existing } = await ok("create_work", { type: "task", title: "Fix the typecheck", ...args });
    return [number, existing ?? false];
  };
  assert.deepEqual(await file({ followsId: source }), ["SAM-3", false]);
  // The same repo, also when the ticket would go to another team.
  assert.deepEqual(await file({ followsId: source, team: "DES" }), ["SAM-3", true]);
  assert.deepEqual(await file({ followsId: source, repo: "site" }), ["SAM-4", false]);
  assert.deepEqual(await file({ followsId: bare }), ["SAM-5", false]);
  assert.deepEqual(await file({ followsId: bare }), ["SAM-5", true]);
  assert.deepEqual(await file({ followsId: bare, team: "DES" }), ["DES-1", false]);
  assert.deepEqual(await file({ followsId: bare, team: "DES" }), ["DES-1", true]);
});

test("a claim with repo fills a missing one and leaves another alone", async () => {
  const { ok, error, ticket, all, history, repoOf, stored, site } = await setup();
  await ok("add_rule", { title: "Style", body: "Plain", scope: "repo", repo: "app" });
  const { id } = await ticket("Search", { repoId: null, team: "SAM" });
  await ok("claim_work", { id });
  await ok("leave_handoff", { id, summary: "Half", nextAction: "Rest" });
  const reply = await ok("claim_work", { id, repo: "app", agent: "Codex" });
  assert.equal(repoOf(id), "app");
  assert.ok(reply.rules.some((rule: any) => rule.title === "Style"), "the rules are those of the repo it got");
  assert.equal("note" in reply, false);
  // The claim from before counts for the repo too.
  assert.deepEqual(all("SELECT DISTINCT p.slug FROM sessions s LEFT JOIN projects p ON p.id = s.project_id"), [{ slug: "app" }]);
  assert.deepEqual(history(id).filter((line) => /Repo/.test(line)), ["Codex: Repo set to App"]);

  await ok("leave_handoff", { id, summary: "Half", nextAction: "Rest" });
  const kept = await ok("claim_work", { id, repo: "site" });
  assert.deepEqual([repoOf(id), kept.note], ["app", "The ticket keeps its repo, app. Only a person can change it."]);
  await ok("leave_handoff", { id, summary: "Half", nextAction: "Rest" });
  assert.equal("note" in (await ok("claim_work", { id, repo: "app" })), false);
  assert.equal(history(id).filter((line) => /Repo/.test(line)).length, 1);

  // A refused claim gives it no repo.
  const other = await ticket("Second", { repoId: null, team: "SAM" });
  await ok("claim_work", { id: other.id });
  const before = stored();
  assert.match((await error("claim_work", { id: other.id, repo: "site" }))!, /takeover|claimed|holds/i);
  assert.equal(await error("claim_work", { id: other.id, repo: "nope", takeover: true }), "Repo not found");
  assert.deepEqual(stored(), before);
  await ok("claim_work", { id: other.id, repo: site, takeover: true });
  assert.equal(repoOf(other.id), "site");
});

test("get_work and claim_work say which repo the ticket has, or that it has none", async () => {
  const { ok, ticket } = await setup();
  const NONE = "No repo is linked.";
  const said = ({ repo, note }: any) => [repo, note];
  const withRepo = await ticket();
  assert.deepEqual(said(await ok("get_work", { id: withRepo.id })), ["app", undefined]);
  assert.deepEqual(said(await ok("claim_work", { id: withRepo.id })), ["app", undefined]);
  await ok("leave_handoff", { id: withRepo.id, summary: "Half", nextAction: "Rest" });
  assert.deepEqual(said(await ok("claim_work", { id: withRepo.id, repo: "site" })), ["app", "The ticket keeps its repo, app. Only a person can change it."]);

  const { id } = await ticket("Second", { repoId: null, team: "SAM" });
  assert.deepEqual(said(await ok("get_work", { id })), [undefined, NONE]);
  assert.deepEqual(said(await ok("claim_work", { id })), [undefined, NONE]);
  await ok("leave_handoff", { id, summary: "Half", nextAction: "Rest" });
  assert.deepEqual(said(await ok("claim_work", { id, repo: "app" })), ["app", undefined]);
  assert.deepEqual(said(await ok("get_work", { id })), ["app", undefined]);
});

test("an agent that takes a ticket out of its repo is told that only a person can", async () => {
  const { ok, error, ticket, repoOf, stored } = await setup();
  const { id } = await ticket();
  const before = stored();
  for (const change of [{ repo: null }, { repo: null, title: "Find" }]) assert.equal(await error("update_work", { id, ...change }), ONLY_A_PERSON, JSON.stringify(change));
  assert.deepEqual([repoOf(id), stored()], ["app", before]);
  // One without a repo has nothing to lose.
  const other = await ticket("Second", { repoId: null, team: "SAM" });
  assert.equal((await ok("update_work", { id: other.id, repo: null, status: "active" })).status, "active");
});

test("a claim with repo and a person's change of repo at that moment never miss each other", async () => {
  const { ok, ticket, all, rightBefore, repoOf, site, error } = await setup();
  const { id } = await ticket("Search", { repoId: null, team: "SAM" });
  const given = rightBefore(/^insert into "sessions"/i, () => all("UPDATE work_items SET project_id = ? WHERE id = ?", site, id));
  const reply = await ok("claim_work", { id, repo: "app" });
  given();
  assert.deepEqual([repoOf(id), reply.note], ["site", "The ticket keeps its repo, site. Only a person can change it."]);
  assert.deepEqual(all("SELECT project_id FROM sessions"), [{ project_id: site }]);

  // Somebody else claims it first.
  const other = await ticket("Second", { repoId: null, team: "SAM" });
  const taken = rightBefore(/^insert into "sessions"/i, () =>
    all("INSERT INTO sessions (id, workspace_id, work_item_id, actor_type, actor_name, status, started_at) SELECT 'ses_x', workspace_id, id, 'agent', 'X', 'active', 1 FROM work_items WHERE id = ?", other.id));
  assert.ok(await error("claim_work", { id: other.id, repo: "app" }));
  taken();
  assert.equal(repoOf(other.id), null);
});

test("update_work moves a ticket, gives it a missing repo and puts it in a column, all in one call", async () => {
  const { ok, ticket, column, place, repoOf, row, history } = await setup();
  await column("DES", "Soon", "next");
  const { id } = await ticket("Search", { repoId: null, team: "SAM" });
  const reply = await ok("update_work", { id, team: "design", repo: "app", column: " soon ", title: "Find", agent: "Codex" });
  assert.deepEqual(reply, { id, number: "DES-1", status: "next", column: "Soon" });
  assert.deepEqual([place(id), repoOf(id), row(id).title], [["next", "Soon"], "app", "Find"]);
  assert.deepEqual(history(id).slice(1), ["Codex: Moved from SAM-1 to Design as DES-1", "Codex: Repo set to App", "Codex: Moved to Soon"]);
  assert.deepEqual(await ok("update_work", { id: "SAM-1", status: "active" }), { id, status: "active" });
  assert.deepEqual(await ok("update_work", { id, column: "Next" }), { id, status: "next" });
  assert.deepEqual(await ok("update_work", { id, repo: "app", team: "DES" }), { id, number: "DES-1", status: "next" });
});

test("a refused update_work changes nothing, whatever else it asks for", async () => {
  const { ok, error, ticket, column, stored, all } = await setup();
  all("UPDATE projects SET require_proof = 1");
  await column("DES", "In review", "built");
  const { id } = await ticket();
  const before = stored();
  const refusals: Array<[Record<string, unknown>, RegExp]> = [
    [{ team: "DES", status: "built" }, /^Nothing was saved: this repo requires proof before an agent sets a task to built/],
    [{ team: "DES", column: "In review", status: "built" }, /^Nothing was saved: this repo requires proof/],
    [{ team: "DES", repo: "site" }, new RegExp(`^${ONLY_A_PERSON}$`)],
    [{ team: "DES", repo: "site", status: "active" }, new RegExp(`^${ONLY_A_PERSON}$`)],
    [{ team: "DES", repo: "nope" }, /^Repo not found$/],
    [{ team: "nope", status: "active" }, /^Invalid team: this workspace has SAM .*DES \(Design\)\. Say which one\.$/],
    [{ team: "DES", column: "nope" }, /^Invalid column: this team has Triage, Backlog, Next, Active, Blocked, Built, In review, Released, Dropped$/],
    [{ column: "In review", status: "built" }, /^Invalid column: this team has Triage, Backlog, Next, Active, Blocked, Built, Released, Dropped$/],
    [{ team: "DES", column: "Next", status: "active" }, /^Invalid column: Next isn't a column for active$/],
  ];
  for (const [change, why] of refusals) {
    assert.match((await error("update_work", { id, title: "Not saved", ...change }))!, why, JSON.stringify(change));
    assert.deepEqual(stored(), before, JSON.stringify(change));
  }
  assert.equal(await error("update_work", { id: "SAM-9", column: "Next" }), "Work item not found");
  assert.equal((await ok("get_work", { id })).work.status, "next");
});

test("a column that means built needs the status too", async () => {
  const { ok, error, ticket, column, place, stored } = await setup();
  await column("SAM", "In review", "built");
  await column("SAM", "Live", "released");
  const { id } = await ticket();
  const before = stored();
  for (const [name, status] of [["In review", "built"], ["Built", "built"], ["live", "released"]]) {
    const { name: called } = (await ok("list_teams", {}))[0].columns.find((one: any) => one.name.toLowerCase() === name.toLowerCase());
    const why = `Invalid column: "${called}" means ${status}. Send status "${status}" with it.`;
    assert.equal(await error("update_work", { id, column: name }), why);
    assert.equal(await error("update_work", { id, column: name, status: "active" }), why);
  }
  assert.deepEqual(stored(), before);
  assert.equal((await ok("update_work", { id, column: "In review", status: "built" })).column, "In review");
  assert.deepEqual(place(id), ["built", "In review"]);
  // Between two columns of the status it has.
  assert.deepEqual(await ok("update_work", { id, column: "Built" }), { id, status: "built" });
  assert.deepEqual(place(id), ["built", "Built"]);
  assert.match((await error("update_work", { id, column: "Live" }))!, /Send status "released" with it/);
});

test("the reply names a column only when the team renamed it or has several", async () => {
  const { ok, done, ticket, column } = await setup();
  await column("SAM", "Soon", "next");
  const columns = (await done("teams/SAM")).columns;
  await done(`columns/${columns.find((one: any) => one.status === "active").id}`, "PATCH", { name: "Doing" });
  await done(`columns/${columns.find((one: any) => one.status === "inbox").id}`, "PATCH", { name: "New" });
  const { id: plain } = await ticket("Plain");
  const { id: other } = await ticket("Other");
  assert.equal((await ok("update_work", { id: other, column: "Soon" })).column, "Soon");
  const inList = (reply: any) => Object.fromEntries(reply.work.map((item: any) => [item.title, item.column]));
  assert.deepEqual(inList(await ok("list_work", {})), { Plain: undefined, Other: "Soon" });
  assert.deepEqual(inList(await ok("open_project", { project: "app" })), { Plain: undefined, Other: "Soon" });
  assert.deepEqual(inList((await ok("get_now", {})).next), { Plain: undefined, Other: "Soon" });
  assert.equal((await ok("get_work", { id: other })).work.column, "Soon");
  assert.equal("column" in (await ok("get_work", { id: plain })).work, false);
  assert.equal((await ok("update_work", { id: plain, status: "active" })).column, "Doing");
  assert.equal((await ok("create_work", { type: "task", title: "Found", repo: "app" })).column, "New");
  assert.equal((await ok("leave_handoff", { id: plain, summary: "Half", nextAction: "Rest", status: "next" })).column, undefined);
  assert.equal((await ok("leave_handoff", { id: plain, summary: "Half", nextAction: "Rest", status: "active" })).column, "Doing");
  assert.deepEqual(await ok("block_work", { id: plain, reason: "Key" }), { ok: true, status: "blocked" });
  await done(`columns/${columns.find((one: any) => one.status === "built").id}`, "PATCH", { name: "In review" });
  assert.equal((await ok("mark_built", { id: plain })).column, "In review");
});

test("list_work by team and by repo", async () => {
  const { ok, error } = await setup();
  const add = (title: string, over: Record<string, unknown>) => ok("create_work", { type: "task", title, ...over });
  await add("One", { repo: "app" });
  await add("Two", { repo: "app", team: "DES" });
  await add("Three", { team: "DES" });
  const list = async (args: Record<string, unknown>) => (await ok("list_work", args)).work.map((item: any) => item.title).sort();
  assert.deepEqual(await list({ team: "DES" }), ["Three", "Two"]);
  assert.deepEqual(await list({ team: "design", repo: "app" }), ["Two"]);
  assert.deepEqual(await list({ repo: "https://github.com/acme/app" }), ["One", "Two"]);
  // What else the call asks for holds for a number too.
  assert.deepEqual([await list({ query: "DES-1", team: "DES" }), await list({ query: "DES-1", team: "SAM" })], [["Two"], []]);
  assert.match((await error("list_work", { team: "nope" }))!, /^Invalid team: this workspace has /);
  assert.equal(await error("list_work", { repo: "nope" }), "Repo not found");
});

test("open_project says which team the repo has, and how many of its open tickets have no repo", async () => {
  const { ok, done } = await setup();
  const open = () => ok("open_project", { project: "app" });
  assert.deepEqual([(await open()).team, "withoutRepo" in (await open())], [FIRST, false]);
  for (const status of ["inbox", "backlog", "active", "released", "dropped"]) await ok("create_work", { type: "task", title: status, team: "SAM", status });
  await ok("create_work", { type: "task", title: "Theirs", team: "DES" });
  assert.equal((await open()).withoutRepo, 3);
  await done("repos/app", "PATCH", { team: "DES" });
  assert.deepEqual([(await open()).team, (await open()).withoutRepo], ["Design", 1]);
});

test("list_teams gives each team's name, key and columns", async () => {
  const { ok, done, column } = await setup();
  await column("DES", "In review", "built");
  await done("teams/DES", "PATCH", { position: 0 });
  const [design, first, ...rest] = await ok("list_teams", {});
  assert.deepEqual([design.name, design.key, first.name, first.key, rest], ["Design", "DES", FIRST, "SAM", []]);
  assert.deepEqual(Object.keys(design), ["name", "key", "columns"]);
  assert.deepEqual(design.columns.slice(4, 8), [
    { name: "Blocked", status: "blocked" }, { name: "Built", status: "built" }, { name: "In review", status: "built" }, { name: "Released", status: "released" },
  ]);
});

test("update_repo does what update_project does, and gives the repo a team", async () => {
  const { ok, error, all } = await setup();
  assert.deepEqual(await ok("update_repo", { repo: "site", name: "Pages", repoUrl: "https://github.com/acme/pages" }), { slug: "site", name: "Pages", repoUrl: "https://github.com/acme/pages" });
  assert.deepEqual(await ok("update_repo", { repo: "git@github.com:acme/pages.git", team: "DES" }), { slug: "site", name: "Pages", repoUrl: "https://github.com/acme/pages", team: "Design" });
  assert.equal((await ok("create_work", { type: "task", title: "T", repo: "site" })).number, "DES-1");
  assert.equal(await error("update_repo", { repo: "nope", name: "X" }), "Repo not found");
  assert.match((await error("update_repo", { repo: "site", team: "nope", name: "X" }))!, /^Invalid team/);
  assert.match((await error("update_repo", { repo: "site", requireProof: false }))!, /only a person can set/);
  assert.deepEqual(all("SELECT name FROM projects WHERE slug = 'site'"), [{ name: "Pages" }]);
});

test("a read-only connection sees list_teams and not update_repo", async () => {
  const { relay, tools } = await setup();
  const reader = (await relay.token("reader", "read")).token;
  const names = (await tools(reader)).map((tool) => tool.name);
  assert.ok(names.includes("list_teams"));
  assert.ok(!names.includes("update_repo"));
  assert.equal((await relay.call(reader, "list_teams")).data.length, 2);
  assert.match((await relay.call(reader, "update_repo", { repo: "app", name: "X" })).error!, /read-only/);
  assert.equal((await relay.call(reader, "open_project", { repo: "app" })).data.team, FIRST);
});

test("no listed description or instruction uses project for a codebase", async () => {
  const { relay, tools, token } = await setup();
  const reader = (await relay.token("reader", "read")).token;
  const instructions = async (by: string) => (await relay.mcp(by, "initialize", {})).body.result.instructions as string;
  const texts = (value: any): string[] =>
    !value || typeof value !== "object" ? [] : Object.entries(value).flatMap(([key, inner]) => (["description", "title"].includes(key) && typeof inner === "string" ? [inner] : texts(inner)));
  const listed = await tools();
  const all = [...listed.flatMap((tool) => texts(tool)), await instructions(token), await instructions(reader)];
  assert.ok(all.length > listed.length * 2);
  assert.deepEqual(all.filter((text) => /project/i.test(text.replace(/\b(open|list|create|update)_projects?\b/g, ""))), []);
  assert.ok((await instructions(token)).includes("A ticket about code has a repo: pass repo to create_work and claim_work."));
});

test("the listed arguments have the new names, and the old ones only where the tool is about them", async () => {
  const { tools } = await setup();
  const listed = await tools();
  const { properties, required } = listed.find((tool) => tool.name === "create_work").inputSchema;
  assert.deepEqual([required, "team" in properties, "repo" in properties], [["type", "title"], true, true]);
  const taking = (name: string) => listed.filter((tool) => name in tool.inputSchema.properties).map((tool) => tool.name).sort();
  assert.deepEqual(taking("project"), ["open_project", "update_project"]);
  assert.deepEqual(taking("team"), ["create_work", "list_work", "update_repo", "update_work"]);
  assert.deepEqual(taking("column"), ["update_work"]);
  assert.deepEqual(taking("repo"), ["add_rule", "claim_work", "create_work", "get_workspace_brief", "list_work", "save_note", "search_notes", "update_repo", "update_work", "write_context"]);
  for (const tool of listed) assert.ok(!tool.inputSchema.properties.scope?.enum.includes("project"), tool.name);
});

test("a refused call that finishes a ticket uses up the status check that came with it, whatever the reason", async () => {
  const { ok, error, ticket, column, all, report, rightBefore } = await setup();
  await column("SAM", "In review", "built");
  const state = { repo: "https://github.com/acme/app", branch: "main", commit: "a".repeat(40), commits: [], files: [], uncommitted: [], unpushed: 0, contentId: "content-1" };
  const { id } = await ticket();
  const { session } = await ok("claim_work", { id });
  await report({ claimed: { work: id, session }, state });
  const checkAt = () => all("SELECT status_check_at FROM agent_runs")[0].status_check_at;
  const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
    ...[{ team: "nope" }, { repo: "nope" }, { repo: "site" }, { repo: null }, { column: "nope" }, { column: "Next" }].map((change): [string, object, RegExp] => ["update_work", change, /./]),
    ["update_work", { priority: "nope" }, /^Invalid priority/],
    ["update_work", { type: "nope" }, /^Invalid type/],
    ["update_work", { severity: "nope" }, /^Invalid severity/],
    ["update_work", { parentId: "SAM-9" }, /^Parent not found$/],
    ["update_work", { parentId: id }, /^Parent not found$/],
    ["update_work", { status: "released", priority: "nope" }, /^Invalid priority/],
    ["mark_built", {}, /handoff/i],
  ];
  for (const [name, change, why] of refusals) {
    await report({ before: id, state });
    assert.ok(checkAt());
    assert.match((await error(name, { id, status: "built", ...change }))!, why, JSON.stringify(change));
    assert.equal(checkAt(), null, `${name} ${JSON.stringify(change)}`);
  }
  // A check that comes with another call at that moment stays for it.
  await report({ before: id, state });
  const newer = rightBefore(/^update "agent_runs"/i, () => all("UPDATE agent_runs SET status_check_at = status_check_at + 50"));
  assert.equal(await error("update_work", { id, status: "built", repo: "site" }), ONLY_A_PERSON);
  newer();
  assert.ok(checkAt());
  // One that finishes nothing leaves another call's check alone.
  await report({ before: id, state });
  assert.ok(await error("update_work", { id, column: "nope" }));
  assert.ok(checkAt());
});
