import assert from "node:assert/strict";
import { test } from "node:test";
import { rows } from "./support/databases.mts";
import { startRelay } from "./support/relay.mts";
import { samsTeams } from "./support/teams.mts";

const { createDb } = await import("../apps/web/src/db/index.ts");
const { ensureSchema } = await import("../apps/web/src/db/migrate.ts");
const { columnOf, columnsOf, deleteColumn } = await import("../apps/web/src/lib/columns.ts");
const { createTeam } = await import("../apps/web/src/lib/teams.ts");

/** Sam's workspace, with the project "app" and a token. */
async function setup() {
  const relay = startRelay();
  await relay.signIn();
  await relay.addProject();
  const { token } = await relay.token();
  const [project] = rows(relay.sqlite, "SELECT id, workspace_id FROM projects");
  const workspace = project.workspace_id as string;
  const team = `team_${workspace}`;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await relay.call(token, name, args);
    assert.equal(error, undefined, `${name} ${JSON.stringify(args)}`);
    return data;
  };
  const ticket = (over: Record<string, unknown> = {}) => ok("create_work", { project: "app", type: "task", title: "Search", ...over });
  const send = async (path: string, method: string, body: unknown) => {
    const res = await relay.api(path, { method, body });
    assert.ok(res.ok, `${path} ${res.status}`);
    return (await res.json()) as any;
  };
  const byPerson = (over: Record<string, unknown> = {}) => send("work", "POST", { repoId: project.id, type: "task", title: "Mine", ...over });
  const addColumn = (id: string, name: string, status: string, position: number, of = team) =>
    relay.sqlite
      .prepare("INSERT INTO board_columns (id, workspace_id, team_id, name, status, position) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, workspace, of, name, status, position);
  const put = (id: string, column: string) => relay.sqlite.prepare("UPDATE work_items SET column_id = ? WHERE id = ?").run(column, id);
  /** The ticket's status and the name of its column, which have to agree. */
  const place = (id: string) => {
    const row = relay.sqlite
      .prepare("SELECT w.status, w.team_id, c.name, c.status AS column_status, c.team_id AS column_team FROM work_items w LEFT JOIN board_columns c ON c.id = w.column_id WHERE w.id = ?")
      .get(id) as any;
    assert.deepEqual([row.column_status, row.column_team], [row.status, row.team_id], `${row.status} is in ${row.name}`);
    return [row.status, row.name];
  };
  const moves = (id: string) =>
    (relay.sqlite.prepare("SELECT body FROM activity WHERE work_item_id = ? AND kind = 'status' ORDER BY rowid").all(id) as any[]).map((row) => row.body);
  return { relay, workspace, team, db: createDb(relay.env.DB as any), ok, ticket, send, byPerson, addColumn, put, place, moves };
}

test("claiming, blocking, handing off, marking built, a merge and a person's move all keep the column in step", async () => {
  const { relay, ok, ticket, send, byPerson, place } = await setup();
  const { id } = await ticket();
  assert.deepEqual(place(id), ["inbox", "Triage"]);
  await ok("claim_work", { id });
  assert.deepEqual(place(id), ["active", "Active"]);
  await ok("block_work", { id, reason: "Key" });
  assert.deepEqual(place(id), ["blocked", "Blocked"]);
  await ok("leave_handoff", { id, summary: "Half", nextAction: "Rest", status: "next" });
  assert.deepEqual(place(id), ["next", "Next"]);
  await ok("mark_built", { id });
  assert.deepEqual(place(id), ["built", "Built"]);
  await ok("update_work", { id, status: "released" });
  assert.deepEqual(place(id), ["released", "Released"]);
  await send(`work/${id}`, "PATCH", { status: "dropped" });
  assert.deepEqual(place(id), ["dropped", "Dropped"]);
  await send(`work/${id}/claim`, "POST", {});
  assert.deepEqual(place(id), ["active", "Active"]);
  await send(`work/${id}/handoff`, "POST", { summary: "Stuck", blockers: ["Key"] });
  assert.deepEqual(place(id), ["blocked", "Blocked"]);

  const merged = await ticket({ title: "Merged", status: "active" });
  await ok("leave_handoff", { id: merged.id, summary: "Done", gitBranch: "feature" });
  const hour = 3_600_000;
  relay.sqlite.exec(`UPDATE work_items SET created_at = created_at - ${3 * hour}; UPDATE handoffs SET created_at = created_at - ${2 * hour}`);
  relay.github.pulls.push({ number: 34, branch: "feature", base: "main", mergedAt: new Date(Date.now() - hour).toISOString(), commits: ["a".repeat(40)] });
  await relay.api("repos/app");
  await relay.settled();
  assert.deepEqual(place(merged.id), ["built", "Built"]);

  // The status it is created with, and what the app is told about it.
  const made = await byPerson({ status: "next" });
  assert.deepEqual(place(made.id), ["next", "Next"]);
  assert.equal(made.columnId, rows(relay.sqlite, `SELECT column_id FROM work_items WHERE id = '${made.id}'`)[0].column_id);
});

test("a ticket stays in its second built column when it is marked built again", async () => {
  const { ok, ticket, send, addColumn, put, place } = await setup();
  addColumn("col_qa", "In QA", "built", 6);
  addColumn("col_doing", "Doing", "active", 9);
  const { id } = await ticket();
  await ok("leave_handoff", { id, summary: "Done" });
  await ok("mark_built", { id });
  assert.deepEqual(place(id), ["built", "Built"]);
  put(id, "col_qa");
  await ok("mark_built", { id });
  assert.deepEqual(place(id), ["built", "In QA"]);
  await send(`work/${id}`, "PATCH", { status: "built" });
  assert.deepEqual(place(id), ["built", "In QA"]);
  // Out of it and back, it starts at the first one again.
  await send(`work/${id}`, "PATCH", { status: "active" });
  assert.deepEqual(place(id), ["active", "Active"]);
  await ok("mark_built", { id });
  assert.deepEqual(place(id), ["built", "Built"]);
  // A claim keeps the column too.
  await send(`work/${id}`, "PATCH", { status: "active" });
  put(id, "col_doing");
  await ok("claim_work", { id });
  assert.deepEqual(place(id), ["active", "Doing"]);
});

test("a column that somebody chose just before the write is kept", async () => {
  const { relay, ticket, send, addColumn, put, place } = await setup();
  addColumn("col_qa", "In QA", "built", 6);
  const { id } = await ticket({ status: "built" });
  const db = relay.env.DB as { prepare: (sql: string) => unknown };
  const { prepare } = db;
  let chosen = false;
  db.prepare = (sql) => {
    if (/^update "work_items"/i.test(sql) && !chosen) {
      chosen = true;
      put(id, "col_qa");
    }
    return prepare(sql);
  };
  await send(`work/${id}`, "PATCH", { status: "built" });
  assert.ok(chosen);
  assert.deepEqual(place(id), ["built", "In QA"]);
});

test("the first column of a status is the first by position, then by id", async () => {
  const { relay, team, ok, ticket, addColumn, place } = await setup();
  addColumn("col_b", "Later", "next", 1);
  addColumn("col_a", "Soon", "next", 1);
  const { id } = await ticket({ status: "next" });
  assert.deepEqual(place(id), ["next", "Soon"]);
  const { id: moved } = await ticket({ title: "Moved" });
  await ok("update_work", { id: moved, status: "next" });
  assert.deepEqual(place(moved), ["next", "Soon"]);
  assert.equal(rows(relay.sqlite, `SELECT id FROM board_columns WHERE team_id = '${team}'`).length, 10);
});

test("a status with only a hidden column still takes tickets", async () => {
  const { relay, ok, ticket, place } = await setup();
  relay.sqlite.exec("UPDATE board_columns SET hidden = 1 WHERE status IN ('blocked', 'built')");
  const { id } = await ticket();
  await ok("block_work", { id, reason: "Key" });
  assert.deepEqual(place(id), ["blocked", "Blocked"]);
  assert.deepEqual(place((await ticket({ title: "Built", status: "built" })).id), ["built", "Built"]);
});

test("a person's new ticket goes to Backlog, an agent's to Triage", async () => {
  const { ticket, byPerson: add, place } = await setup();
  const byPerson = await add();
  const byAgent = await ticket();
  const followUp = await ticket({ title: "Filters", followsId: byAgent.id, status: "next" });
  assert.equal(byPerson.status, "backlog");
  assert.equal(byAgent.status, "inbox");
  assert.equal(followUp.status, "inbox");
  assert.deepEqual([byPerson, byAgent, followUp].map(({ id }) => place(id)), [["backlog", "Backlog"], ["inbox", "Triage"], ["inbox", "Triage"]]);
  // A status that was given is kept.
  assert.equal((await add({ status: "inbox" })).status, "inbox");
  assert.equal((await ticket({ title: "Later", status: "backlog" })).status, "backlog");
});

test("with triage off, all of those and a move to inbox land in Backlog", async () => {
  const { relay, ok, ticket, send, byPerson, place, moves } = await setup();
  relay.sqlite.exec("UPDATE teams SET triage = 0");
  const backlog = ["backlog", "Backlog"];
  const first = await ticket();
  for (const made of [first, await byPerson(), await byPerson({ status: "inbox" }), await ticket({ title: "Given", status: "inbox" }), await ticket({ title: "Filters", followsId: first.id, status: "next" })]) {
    assert.equal(made.status, "backlog");
    assert.deepEqual(place(made.id), backlog);
  }

  // Where it really went is what the activity and the replies say.
  const { id } = await ticket({ title: "Moved", status: "next" });
  assert.deepEqual(await ok("update_work", { id, status: "inbox" }), { id, status: "backlog" });
  assert.deepEqual([place(id), moves(id)], [backlog, ["Moved to backlog"]]);
  await send(`work/${id}`, "PATCH", { status: "inbox" });
  assert.deepEqual([place(id), moves(id)], [backlog, ["Moved to backlog"]], "it was there already");
  await send(`work/${id}`, "PATCH", { status: "next" });
  await send(`work/${id}`, "PATCH", { status: "inbox" });
  assert.deepEqual([place(id), moves(id)], [backlog, ["Moved to backlog", "Moved to next", "Moved to backlog"]]);
  await ok("claim_work", { id });
  assert.equal((await ok("leave_handoff", { id, summary: "Not now", status: "inbox" })).status, "backlog");
  assert.deepEqual(place(id), backlog);
});

test("a ticket goes by its own team's triage and columns", async () => {
  const { relay, workspace, db, ok, ticket, place } = await setup();
  const design = await createTeam(db, workspace, { name: "Design" }, []);
  relay.sqlite.exec(`UPDATE teams SET triage = 0 WHERE id = '${design.id}'; UPDATE board_columns SET name = 'Later' WHERE id = 'col_${design.id}_backlog'`);
  const theirs = await ticket({ status: "next" });
  relay.sqlite.exec(`UPDATE work_items SET team_id = '${design.id}', number = 1 WHERE id = '${theirs.id}'`);
  const ours = await ticket({ title: "Ours", status: "next" });
  for (const { id } of [theirs, ours]) await ok("update_work", { id, status: "inbox" });
  assert.deepEqual([place(theirs.id), place(ours.id)], [["backlog", "Later"], ["inbox", "Triage"]]);
});

test("a ticket that an old Worker added has no column until the next start", async () => {
  const { relay, workspace, ok, place } = await setup();
  relay.sqlite.exec(`INSERT INTO work_items (id, workspace_id, project_id, type, title, created_at, updated_at)
    SELECT 'wrk_old', '${workspace}', id, 'task', 'Old', 1, 1 FROM projects`);
  await ok("claim_work", { id: "wrk_old" });
  await ok("update_work", { id: "wrk_old", status: "inbox" });
  await ok("update_work", { id: "wrk_old", status: "next" });
  assert.deepEqual(rows(relay.sqlite, "SELECT status, column_id FROM work_items"), [{ status: "next", column_id: null }]);
  await ensureSchema(relay.env.DB as any);
  assert.deepEqual(place("wrk_old"), ["next", "Next"]);
});

test("a column that disagrees with the status is shown as the status's first column", async () => {
  const { relay, workspace, team, db, ticket, addColumn, put } = await setup();
  addColumn("col_qa", "In QA", "built", 6);
  const design = await createTeam(db, workspace, { name: "Design" }, []);
  const columns = await columnsOf(db, workspace);
  const { id } = await ticket();
  const shown = async () => columnOf((await db.query.workItems.findFirst({ where: (item, { eq }) => eq(item.id, id) }))!, columns)?.name;
  assert.equal(await shown(), "Triage");
  // An old Worker writes only the status.
  relay.sqlite.exec("UPDATE work_items SET status = 'built'");
  assert.equal(await shown(), "Built");
  put(id, "col_qa");
  assert.equal(await shown(), "In QA");
  put(id, `col_${design.id}_built`);
  assert.equal(await shown(), "Built", "another team's column");
  assert.equal(columnOf({ columnId: null, status: "next", teamId: design.id }, columns)?.id, `col_${design.id}_next`);
  assert.equal(columnOf({ columnId: null, status: "next", teamId: null }, columns), undefined);

  // By status, then position: In QA has the same position as Released.
  const names = ["Triage", "Backlog", "Next", "Active", "Blocked", "Built", "In QA", "Released", "Dropped"];
  assert.deepEqual((await columnsOf(db, workspace, team)).map((column) => column.name), names);
  assert.deepEqual((await columnsOf(db, workspace, team))[6], { id: "col_qa", teamId: team, name: "In QA", status: "built", position: 6, hidden: false });
  assert.equal(columns.length, 17);
  assert.deepEqual(await columnsOf(db, "ws_other"), []);
});

// Managing columns.

const names = async (done: (path: string) => Promise<any>, team = "SAM") => (await done(`teams/${team}`)).columns.map((column: any) => column.name);
const FIRST = ["Triage", "Backlog", "Next", "Active", "Blocked", "Built", "Released", "Dropped"];
const LAST_ONE = "Invalid column: every status keeps at least one. Hide it instead";

test("a new column comes last in its status, and is renamed, hidden and put in another place", async () => {
  const { done, refused, ticket, place, first } = await samsTeams();
  const review = await done("teams/SAM/columns", "POST", { name: " In review ", status: "built" });
  assert.deepEqual({ ...review, id: "", position: 0 }, { id: "", teamId: first, name: "In review", status: "built", position: 0, hidden: false });
  const qa = await done("teams/SAM/columns", "POST", { name: "In QA", status: "built" });
  await done("teams/SAM/columns", "POST", { name: "Soon", status: "next" });
  assert.deepEqual(await names(done), ["Triage", "Backlog", "Next", "Soon", "Active", "Blocked", "Built", "In review", "In QA", "Released", "Dropped"]);

  // Its place among those of its status, never outside them.
  await done(`columns/${qa.id}`, "PATCH", { position: 0 });
  assert.deepEqual((await names(done)).slice(5), ["Blocked", "In QA", "Built", "In review", "Released", "Dropped"]);
  assert.deepEqual(place((await ticket("Search", { status: "built" })).id), ["built", "In QA"], "the first one takes new tickets");
  await done(`columns/${qa.id}`, "PATCH", { position: 1 });
  assert.deepEqual((await names(done)).slice(5), ["Blocked", "Built", "In QA", "In review", "Released", "Dropped"]);
  await done(`columns/${qa.id}`, "PATCH", { position: 50 });
  assert.deepEqual((await names(done)).slice(5), ["Blocked", "Built", "In review", "In QA", "Released", "Dropped"]);

  const changed = await done(`columns/${qa.id}`, "PATCH", { name: "QA", hidden: true });
  assert.deepEqual([changed.name, changed.hidden, changed.status], ["QA", true, "built"]);
  assert.equal((await done(`columns/${qa.id}`, "PATCH", { hidden: false })).name, "QA");
  for (const body of [{ hidden: 1 }, { position: -1 }, { position: "0" }, { name: "" }, { name: "x".repeat(101) }]) assert.equal((await refused(`columns/${qa.id}`, "PATCH", body))[0], 400, JSON.stringify(body));
  assert.deepEqual(await refused(`columns/${qa.id}`, "PATCH", { status: "next", name: "No" }), [400, "Invalid status: a column keeps the one it was made with"]);
  assert.deepEqual(await refused("teams/SAM/columns", "POST", { name: "X", status: "done" }), [400, "Invalid status: done. Use one of inbox, backlog, next, active, blocked, built, released, dropped"]);
  assert.equal((await refused("teams/SAM/columns", "POST", { name: "X" }))[0], 400);
  assert.deepEqual(await refused("columns/col_gone", "PATCH", { name: "X" }), [404, "Column not found"]);
});

test("a column can't take another status's word or a name in use", async () => {
  const { done, refused, all, rightBefore, first, workspace } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const { id } = await done("teams/SAM/columns", "POST", { name: "Soon", status: "next" });
  for (const name of ["active", "Active", " BUILT ", "inbox", "Triage"]) {
    const error = `Invalid name: ${name.trim()} is the word for another status`;
    assert.deepEqual(await refused(`columns/${id}`, "PATCH", { name }), [400, error]);
    assert.deepEqual(await refused("teams/SAM/columns", "POST", { name, status: "next" }), [400, error]);
  }
  await done(`columns/col_${first}_active`, "PATCH", { name: "Doing" });
  // Also when no column has that name any more.
  assert.equal((await refused(`columns/${id}`, "PATCH", { name: "Active" }))[0], 400);
  for (const name of ["doing", "Next"]) {
    const error = [400, `Invalid name: this team has a column called ${name} already`];
    assert.deepEqual(await refused(`columns/${id}`, "PATCH", { name }), error);
    assert.deepEqual(await refused("teams/SAM/columns", "POST", { name, status: "next" }), error);
  }
  // Its own name in another case, its own status's word, and a name that another team uses.
  assert.equal((await done(`columns/${id}`, "PATCH", { name: "SOON" })).name, "SOON");
  await done(`columns/col_${first}_active`, "PATCH", { name: "In progress" });
  assert.equal((await done("teams/SAM/columns", "POST", { name: "Active", status: "active" })).name, "Active");
  assert.equal((await done("teams/DES/columns", "POST", { name: "SOON", status: "next" })).name, "SOON");

  // Somebody takes the name at the same moment.
  const taken = rightBefore(/^insert into "board_columns"/i, () => all("INSERT INTO board_columns (id, workspace_id, team_id, name, status, position) VALUES ('col_x', ?, ?, 'Now', 'next', 9)", workspace, first));
  assert.deepEqual(await refused("teams/SAM/columns", "POST", { name: "Now", status: "next" }), [400, "Invalid name: this team has a column called Now already"]);
  taken();
});

test("the last column of a status can't be deleted, and a deleted one's tickets go to the next of that status", async () => {
  const { done, refused, ticket, place, row, first } = await samsTeams();
  assert.deepEqual(await refused(`columns/col_${first}_built`, "DELETE"), [400, LAST_ONE]);
  const review = (await done("teams/SAM/columns", "POST", { name: "In review", status: "built" })).id;
  const qa = (await done("teams/SAM/columns", "POST", { name: "In QA", status: "built" })).id;
  const ids: string[] = [];
  for (const columnId of [`col_${first}_built`, review, qa]) {
    const { id } = await ticket("Search", { status: "built" });
    await done(`work/${id}`, "PATCH", { columnId });
    ids.push(id);
  }
  const before = row(ids[1]);
  await done(`columns/${review}`, "DELETE");
  assert.deepEqual(ids.map((id) => place(id)[1]), ["Built", "In QA", "In QA"]);
  assert.deepEqual({ ...row(ids[1]), column_id: review, place: before.place }, before, "nothing else about it changed");
  // After the last one comes the one before it.
  await done(`columns/${qa}`, "DELETE");
  assert.deepEqual(ids.map((id) => place(id)[1]), ["Built", "Built", "Built"]);
  assert.deepEqual(await refused(`columns/col_${first}_built`, "DELETE"), [400, LAST_ONE]);
  assert.deepEqual(await refused(`columns/${qa}`, "DELETE"), [404, "Column not found"]);
  assert.deepEqual(await names(done), FIRST);
});

test("two columns of a status deleted at once leave one", async () => {
  const { db, done, ticket, place, first } = await samsTeams();
  const { id: soon } = await done("teams/SAM/columns", "POST", { name: "Soon", status: "next" });
  const { id } = await ticket();
  const both = await Promise.allSettled([deleteColumn(db, `col_${first}_next`), deleteColumn(db, soon)]);
  assert.deepEqual(both.map((one) => (one.status === "fulfilled" ? "deleted" : one.reason.message)).sort(), [LAST_ONE, "deleted"]);
  assert.equal((await names(done)).length, 8);
  assert.equal(place(id)[0], "next");
});

test("moving between two built columns keeps the verdict and the merge", async () => {
  const { done, ok, ticket, all, row, place, history, first } = await samsTeams();
  const { id: qa } = await done("teams/SAM/columns", "POST", { name: "In QA", status: "built" });
  const { id } = await ticket();
  await ok("claim_work", { id });
  await ok("leave_handoff", { id, summary: "Done" });
  await ok("mark_built", { id });
  all("UPDATE work_items SET merged_at = 5, merged_pr = 34, merged_url = 'u', merge_acted = 'built', merge_basis = 'b' WHERE id = ?", id);
  all("UPDATE agent_runs SET status_check_at = 5");
  const { column_id, place: from, updated_at, ...before } = row(id);
  await done(`work/${id}`, "PATCH", { columnId: qa });
  assert.deepEqual(place(id), ["built", "In QA"]);
  await done(`work/${id}`, "PATCH", { columnId: qa });
  const { column_id: _, place: to, updated_at: __, ...after } = row(id);
  assert.deepEqual(after, before);
  assert.ok(to < from, "at the top of the new column");
  assert.deepEqual(history(id).slice(-1), ["Sam: Moved to In QA"]);
  assert.equal(history(id).filter((line) => line.includes("In QA")).length, 1, "the second time it was there already");
  await done(`work/${id}`, "PATCH", { columnId: `col_${first}_built` });
  assert.deepEqual(place(id), ["built", "Built"]);
});

test("a move to a column of another status is a change of status", async () => {
  const { done, refused, ticket, row, place, history } = await samsTeams();
  const { id: qa } = await done("teams/SAM/columns", "POST", { name: "In QA", status: "built" });
  const { id: soon } = await done("teams/SAM/columns", "POST", { name: "Soon", status: "next" });
  const { id } = await ticket("Search", { status: "active" });
  await done(`work/${id}`, "PATCH", { columnId: qa, title: "Find" });
  assert.deepEqual([place(id), row(id).title, JSON.parse(row(id).proof).verdict, row(id).built_by], [["built", "In QA"], "Find", "none", "Sam"]);
  assert.equal(history(id).at(-1), "Sam: Moved to built");
  await done(`work/${id}`, "PATCH", { columnId: soon, status: "next" });
  assert.deepEqual([place(id), row(id).proof], [["next", "Soon"], null]);
  assert.deepEqual(await refused(`work/${id}`, "PATCH", { columnId: qa, status: "next" }), [400, "Invalid column: In QA isn't a column for next"]);
  assert.deepEqual(await refused(`work/${id}`, "PATCH", { columnId: "col_gone" }), [404, "Column not found"]);
});

test("a column chosen while the ticket or the column changes never leaves them apart", async () => {
  const { done, ticket, all, place, rightBefore, first } = await samsTeams();
  const { id: qa } = await done("teams/SAM/columns", "POST", { name: "In QA", status: "built" });
  const { id } = await ticket("Search", { status: "built" });
  // Its status changes just before: the column that was chosen still decides.
  const changed = rightBefore(/^update "work_items"/i, () => all("UPDATE work_items SET status = 'active', column_id = ? WHERE id = ?", `col_${first}_active`, id));
  await done(`work/${id}`, "PATCH", { columnId: qa });
  changed();
  assert.deepEqual(place(id), ["built", "In QA"]);
  // The column is deleted just before, while the ticket has its status and while it doesn't.
  for (const status of ["built", "next"]) {
    const { id: review } = await done("teams/SAM/columns", "POST", { name: "In review", status: "built" });
    await done(`work/${id}`, "PATCH", { status: "next" });
    await done(`work/${id}`, "PATCH", { status });
    const gone = rightBefore(/^update "work_items"/i, () => all("DELETE FROM board_columns WHERE id = ?", review));
    await done(`work/${id}`, "PATCH", { columnId: review });
    gone();
    assert.deepEqual(place(id), ["built", "Built"], status);
  }
});

test("a Triage column chosen in a team without triage puts the ticket in Backlog", async () => {
  const { done, ticket, place, first } = await samsTeams();
  await done("teams/SAM", "PATCH", { triage: false });
  const { id } = await ticket();
  await done(`work/${id}`, "PATCH", { columnId: `col_${first}_inbox` });
  assert.deepEqual(place(id), ["backlog", "Backlog"]);
});
