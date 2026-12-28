// Which team and repo a new ticket gets. Each test has the next rule point somewhere else, to show which one wins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { samsTeams } from "./support/teams.mts";

const { placeTicket } = await import("../apps/web/src/lib/placement.ts");
const { createRepo } = await import("../apps/web/src/lib/repos.ts");
const { deleteTeam } = await import("../apps/web/src/lib/team-moves.ts");
const { findTeam } = await import("../apps/web/src/lib/teams.ts");
const { createWorkItem } = await import("../apps/web/src/lib/work.ts");

/** Sam's workspace with the teams SAM, DES, OPS and LEG, and the repos app (SAM's), site (LEG's) and docs (SAM's). */
async function setup() {
  const made = await samsTeams();
  const { done, all, db, workspace, ticket } = made;
  for (const name of ["Design", "Ops", "Legal"]) await done("teams", "POST", { name });
  const repo = async (name: string, repoUrl?: string) => (await done("repos", "POST", { name, repoUrl })).id as string;
  const [site, docs] = [await repo("Site", "https://github.com/acme/site"), await repo("Docs")];
  await done("repos/site", "PATCH", { team: "LEG" });
  const inTeam = async (team: string, over: Record<string, unknown> = {}) => (await ticket(`In ${team}`, { team, repoId: undefined, ...over })).id as string;
  /** Where a new ticket goes, as the team's key and the repo's slug. */
  const place = async (input: Parameters<typeof placeTicket>[2]) => {
    const { team, repo } = await placeTicket(db, workspace, input);
    return [team.key, repo?.slug ?? null];
  };
  const userId = all("SELECT id FROM users")[0].id as string;
  return { ...made, site, docs, repo, inTeam, place, userId };
}
const TEAMS = "Invalid team: this workspace has SAM (Sam's workspace), DES (Design), OPS (Ops), LEG (Legal). Say which one.";

test("the team is the one it names", async () => {
  const { inTeam, place } = await setup();
  assert.deepEqual(await place({ team: "DES", followsId: await inTeam("OPS"), parentId: await inTeam("LEG"), repo: "app" }), ["DES", "app"]);
});

test("a team is named by its key, a former key, its name or its id", async () => {
  const { place, done, db, workspace } = await setup();
  const { id } = await findTeam(db, workspace, "DES");
  await done("teams/DES", "PATCH", { key: "UX" });
  for (const team of ["UX", " ux ", "des", "Design", "design ", id]) assert.deepEqual(await place({ team }), ["UX", null], team);
  // A key comes before a name.
  await done("teams/OPS", "PATCH", { name: "UX" });
  assert.deepEqual(await place({ team: "ux" }), ["UX", null]);
  await assert.rejects(place({ team: "Nobody" }), { message: "Invalid team: this workspace has SAM (Sam's workspace), UX (Design), OPS (UX), LEG (Legal). Say which one." });
});

test("a name that two teams have names neither", async () => {
  const { place, done } = await setup();
  await done("teams/OPS", "PATCH", { name: "Design" });
  await assert.rejects(place({ team: "design" }), /^Error: Invalid team: this workspace has .*DES \(Design\), OPS \(Design\)/);
});

test("else the team is that of the ticket it follows", async () => {
  const { inTeam, place } = await setup();
  assert.deepEqual(await place({ followsId: await inTeam("DES"), parentId: await inTeam("OPS"), repo: "site" }), ["DES", "site"]);
});

test("else that of its parent", async () => {
  const { inTeam, place } = await setup();
  assert.deepEqual(await place({ parentId: await inTeam("OPS"), repo: "site" }), ["OPS", "site"]);
});

test("else its repo's, and a repo without one has the first team", async () => {
  const { place, all, done } = await setup();
  assert.deepEqual(await place({ repo: "site" }), ["LEG", "site"]);
  assert.deepEqual(all("SELECT team_id FROM projects WHERE slug = 'docs'"), [{ team_id: null }]);
  assert.deepEqual(await place({ repo: "docs" }), ["SAM", "docs"]);
  // It stays with the team that was first.
  await done("teams/OPS", "PATCH", { position: 0 });
  assert.deepEqual(await place({ repo: "docs" }), ["SAM", "docs"]);
});

test("else the only one", async () => {
  const { db, workspace } = await samsTeams();
  const { team, repo } = await placeTicket(db, workspace, {});
  assert.deepEqual([team.key, repo], ["SAM", null]);
});

test("else it is an error that lists the teams, 20 at most, for an agent and in the app", async () => {
  const { place, call, refused, done, all } = await setup();
  await assert.rejects(place({}), { message: TEAMS });
  assert.equal((await call("create_work", { type: "task", title: "T" })).error, TEAMS);
  assert.deepEqual(await refused("work", "POST", { type: "task", title: "T" }), [400, TEAMS]);
  for (let n = 0; n < 20; n++) await done("teams", "POST", { name: `Team ${n}`, key: `T${n}` });
  await assert.rejects(place({}), (error: Error) => error.message.split(" (").length === 21 && / and 4 more\. Say which one\.$/.test(error.message));
  assert.equal(all("SELECT * FROM work_items").length, 0);
});

test("the repo is the one it names", async () => {
  const { inTeam, place, app, site } = await setup();
  assert.deepEqual(await place({ repo: "docs", followsId: await inTeam("DES", { repoId: site }), parentId: await inTeam("OPS", { repoId: app }) }), ["DES", "docs"]);
});

test("a repo is named by its slug, its id, a link to it or its git address", async () => {
  const { place, site, relay } = await setup();
  const names = ["site", site, " site ", "https://relay.test/app/projects/site", "https://relay.test/app/repos/site?tab=notes", "git@github.com:Acme/site.git", "https://github.com/acme/site"];
  for (const repo of names) assert.deepEqual(await place({ repo }), ["LEG", "site"], repo);
  relay.sqlite.exec("INSERT INTO projects (id, workspace_id, name, slug, created_at) VALUES ('prj_x', 'ws_x', 'X', 'x', 1)");
  for (const repo of ["x", "prj_x", "nope", "https://github.com/acme/nope", "https://relay.test/app/work/site"]) await assert.rejects(place({ repo }), { message: "Repo not found" }, repo);
});

test("else the repo is that of the ticket it follows", async () => {
  const { inTeam, place, app, site } = await setup();
  assert.deepEqual(await place({ followsId: await inTeam("DES", { repoId: site }), parentId: await inTeam("OPS", { repoId: app }) }), ["DES", "site"]);
});

test("else that of its parent, also when the one it follows has none", async () => {
  const { inTeam, place, app } = await setup();
  assert.deepEqual(await place({ followsId: await inTeam("DES"), parentId: await inTeam("OPS", { repoId: app }) }), ["DES", "app"]);
});

test("else it has none", async () => {
  const { inTeam, place } = await setup();
  assert.deepEqual(await place({ parentId: await inTeam("OPS") }), ["OPS", null]);
});

test("a ticket of another workspace is no ticket to go by", async () => {
  const { relay, place } = await setup();
  relay.sqlite.exec("INSERT INTO work_items (id, workspace_id, type, title, created_at, updated_at) VALUES ('wrk_x', 'ws_x', 'task', 'X', 1, 1)");
  await assert.rejects(place({ followsId: "wrk_x" }), { message: "Work item not found" });
  await assert.rejects(place({ parentId: "wrk_x" }), { message: "Parent not found" });
});

test("a person's ticket goes to Backlog, or to the column they add it from", async () => {
  const { done, refused, row, site } = await setup();
  const add = (body: Record<string, unknown>) => done("work", "POST", { type: "task", title: "T", ...body });
  const at = (id: string) => [row(id).status, row(id).column_id];
  const soon = (await done("teams/DES/columns", "POST", { name: "Soon", status: "next" })).id;
  const plain = await add({ team: "DES" });
  assert.deepEqual([plain.number, plain.status], ["DES-1", "backlog"]);
  const team = (await done("teams/DES")).team.id;
  const placed = await add({ team, columnId: soon, repoId: site });
  assert.deepEqual([placed.number, at(placed.id), placed.repoId], ["DES-2", ["next", soon], site]);
  // A column says which team, before the repo does.
  assert.equal((await add({ columnId: soon, repoId: site })).number, "DES-3");
  const body = { type: "task", title: "T", columnId: soon };
  assert.deepEqual(await refused("work", "POST", { ...body, team: "OPS" }), [400, "Invalid column: it belongs to another team"]);
  assert.deepEqual(await refused("work", "POST", { ...body, status: "built" }), [400, "Invalid column: Soon isn't a column for built"]);
  assert.deepEqual(await refused("work", "POST", { ...body, columnId: "col_nope" }), [404, "Column not found"]);
});

test("a column deleted, or Triage turned off, while a ticket is added to it leaves the ticket in one that is there", async () => {
  const { done, all, rightBefore, place } = await samsTeams();
  const soon = (await done("teams/SAM/columns", "POST", { name: "Soon", status: "next" })).id;
  const gone = rightBefore(/^insert into "work_items"/i, () => all("DELETE FROM board_columns WHERE id = ?", soon));
  const one = await done("work", "POST", { type: "task", title: "T", columnId: soon });
  gone();
  assert.deepEqual(place(one.id), ["next", "Next"]);
  const triage = (await done("teams/SAM")).columns.find((column: any) => column.status === "inbox").id;
  await done("teams/SAM", "PATCH", { triage: false });
  assert.deepEqual(place((await done("work", "POST", { type: "task", title: "T", columnId: triage })).id), ["backlog", "Backlog"]);
});

test("a named team that is deleted at that moment takes no ticket", async () => {
  const { db, workspace, all, call, rightBefore } = await setup();
  const { id } = await findTeam(db, workspace, "DES");
  const gone = rightBefore(/^insert into "work_items"/i, () => all("UPDATE teams SET position = 1000000000 WHERE id = ?", id) && all("UPDATE team_keys SET current = 0 WHERE team_id = ?", id));
  const { error } = await call("create_work", { type: "task", title: "T", team: "DES" });
  gone();
  assert.match(error!, /^Invalid team: this workspace has SAM .*, OPS \(Ops\), LEG \(Legal\)\. Say which one\.$/);
  assert.equal(all("SELECT * FROM work_items").length, 0);
});

test("a repo starts in the only team of whoever creates it, else in the first", async () => {
  const { relay, workspace, all, repo, call } = await setup();
  const teamOf = (id: string) => all("SELECT k.key FROM projects p LEFT JOIN team_keys k ON k.team_id = p.team_id AND k.current = 1 WHERE p.id = ?", id)[0].key;
  // Sam is in all four.
  assert.equal(teamOf(await repo("Several")), null);
  await relay.devSignIn("ana@example.com", "Ana");
  await relay.joinWorkspace(workspace);
  assert.equal(teamOf(await repo("None")), null);
  await relay.api("teams/DES/members/me", { method: "POST" });
  assert.equal(teamOf(await repo("Mine")), "DES");
  // Over MCP it is whose connection it is.
  const hers = (await relay.token("ana")).token;
  for (const [name, args] of [["create_project", { name: "Hers" }], ["open_project", { repoUrl: "https://github.com/acme/hers-too" }]] as const) {
    assert.equal((await relay.call(hers, name, args)).error, undefined);
  }
  assert.deepEqual(["hers", "hers-too"].map((slug) => teamOf(all("SELECT id FROM projects WHERE slug = ?", slug)[0].id)), ["DES", "DES"]);
  assert.equal((await call("open_project", { repoUrl: "https://github.com/acme/hers-too" })).data.team, "Design");
});

test("a repo's team can be changed, moves no tickets, and one that is deleted counts as the first", async () => {
  const { done, refused, place, all, db, workspace, ticket, row, app, userId } = await setup();
  const { id } = await ticket("Ours", { repoId: app });
  const revisions = () => all("SELECT * FROM revisions").length;
  const before = revisions();
  await done("repos/app", "PATCH", { team: "DES" });
  assert.deepEqual([await place({ repo: "app" }), row(id).number], [["DES", "app"], 1]);
  // Restoring a version doesn't bring a team back, so a change of only that makes none.
  assert.equal(revisions(), before);
  assert.deepEqual((await refused("repos/app", "PATCH", { team: "NONE", name: "Not saved" }))[0], 400);
  assert.equal(all("SELECT name FROM projects WHERE id = ?", app)[0].name, "App");
  await deleteTeam(db, workspace, (await findTeam(db, workspace, "DES")).id, "OPS", { name: "Sam" });
  assert.deepEqual(await place({ repo: "app" }), ["OPS", "app"]);
  all("UPDATE projects SET team_id = 'team_gone' WHERE id = ?", app);
  assert.deepEqual(await place({ repo: "app" }), ["SAM", "app"]);
  const made = await createRepo(db, workspace, { name: "Direct" }, { name: "Sam", machine: null }, userId);
  assert.equal(made.teamId, null);
  const item = await createWorkItem(db, workspace, { type: "human", name: "Sam", userId }, { type: "task", title: "T", repoId: made.id });
  assert.equal(item.teamId, `team_${workspace}`);
});
