import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { drizzle, rows } from "./support/databases.mts";
import { startRelay } from "./support/relay.mts";
import { samsTeams, scans } from "./support/teams.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { createDb } = await import("../apps/web/src/db/index.ts");
const { ensureSchema } = await import("../apps/web/src/db/migrate.ts");
const { columnsOf } = await import("../apps/web/src/lib/columns.ts");
const { createTeam, insertNumbered, joinTeam, teamsOf, ticketId } = await import("../apps/web/src/lib/teams.ts");

type Relay = ReturnType<typeof startRelay>;
const json = async (res: Response) => (await res.json()) as any;
const LINK = "https://relay.test/app/work/";

/** Sam's workspace, with the project "app" and a token. */
async function setup() {
  const relay = startRelay();
  await relay.devSignIn("sam@example.com", "Sam");
  await relay.addProject();
  const { token } = await relay.token();
  const workspace = rows(relay.sqlite, "SELECT id FROM workspaces")[0].id as string;
  const ok = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await relay.call(token, name, args);
    assert.equal(error, undefined, `${name} ${JSON.stringify(args)}`);
    return data;
  };
  const ticket = async (title: string, over: Record<string, unknown> = {}) => ok("create_work", { project: "app", type: "task", title, ...over });
  return { relay, token, workspace, db: createDb(relay.env.DB as any), ok, ticket };
}
const TEAM_TABLES = ["teams", "team_keys", "team_members", "board_columns"];
const teamRows = (sqlite: any) => Object.fromEntries(TEAM_TABLES.map((table) => [table, rows(sqlite, `SELECT * FROM ${table} ORDER BY 1, 2, 3`)]));

test("a new workspace has one team named after it, with its owner in it", async () => {
  const { relay, workspace } = await setup();
  const [user] = rows(relay.sqlite, "SELECT id FROM users");
  const { teams, team_keys, team_members, board_columns } = teamRows(relay.sqlite);
  assert.deepEqual(teams.map(({ created_at, ...team }) => team), [
    { id: `team_${workspace}`, workspace_id: workspace, name: "Sam's workspace", position: 0, triage: 1, ships_code: 1, last_number: 0 },
  ]);
  assert.deepEqual(team_keys, [{ workspace_id: workspace, team_id: `team_${workspace}`, key: "SAM", current: 1 }]);
  assert.deepEqual(team_members, [{ workspace_id: workspace, team_id: `team_${workspace}`, user_id: user.id }]);
  assert.equal(board_columns.length, 8);
});

test("a new workspace gets the same team as one that is upgraded", async () => {
  for (const [name, key] of [["Sam", "SAM"], ["3D art", "DAR"], ["Workspace", "WOR"], ["موبايل", "TEAM"], ["A very long name that is cut off somewhere in the middle", "AVE"]]) {
    const fresh = startRelay();
    await fresh.devSignIn("sam@example.com", name);
    const made = teamRows(fresh.sqlite);
    assert.equal(made.team_keys[0].key, key);
    // The same workspace, in a database from before teams.
    const upgraded = startRelay((sqlite) => {
      drizzle(sqlite, "0015");
      for (const table of ["workspaces", "members"]) {
        for (const row of rows(fresh.sqlite, `SELECT * FROM ${table}`)) {
          const names = Object.keys(row);
          sqlite.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...(Object.values(row) as any[]));
        }
      }
    });
    await ensureSchema(upgraded.env.DB as any);
    assert.deepEqual(teamRows(upgraded.sqlite), made, name);
  }
});

/** What a Worker from before teams leaves behind when it makes a workspace. */
function dropTeams(relay: Relay) {
  for (const table of TEAM_TABLES) relay.sqlite.exec(`DELETE FROM ${table}`);
}

test("a workspace without a team gets one when it is needed, however many ask at once or the backfill does too", async () => {
  const { relay, db, workspace } = await setup();
  const before = teamRows(relay.sqlite);
  dropTeams(relay);
  const [first, second] = await Promise.all([teamsOf(db, workspace), teamsOf(db, workspace)]);
  assert.deepEqual(first, [{ id: `team_${workspace}`, name: "Sam's workspace", key: "SAM", triage: true, shipsCode: true, position: 0 }]);
  assert.deepEqual(second, first);
  assert.deepEqual(teamRows(relay.sqlite), before);

  // An old Worker's ticket makes the next start give the workspace a team.
  dropTeams(relay);
  const [project] = rows(relay.sqlite, "SELECT id FROM projects");
  relay.sqlite.exec(`INSERT INTO work_items (id, workspace_id, project_id, type, title, created_at, updated_at) VALUES ('wrk_old', '${workspace}', '${project.id}', 'task', 'Old', 1, 1)`);
  await Promise.all([teamsOf(db, workspace), ensureSchema(relay.env.DB as any), teamsOf(db, workspace)]);
  const { teams, ...rest } = teamRows(relay.sqlite);
  assert.deepEqual(teams.map(({ last_number, ...team }) => team), before.teams.map(({ last_number, ...team }) => team));
  assert.deepEqual({ teams: before.teams, ...rest }, before);
});

test("someone who accepts an invite joins the first team", async () => {
  const { relay, workspace, db } = await setup();
  await createTeam(db, workspace, { name: "Design" }, []);
  relay.sqlite.exec(`INSERT INTO invites (id, workspace_id, email, token, created_at) VALUES ('inv_1', '${workspace}', 'ana@example.com', 'abc', 1)`);
  await relay.devSignIn("ana@example.com", "Ana");
  assert.equal((await relay.api("invites/abc/accept", { method: "POST" })).status, 200);
  const teams = rows(relay.sqlite, "SELECT m.team_id FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.email = 'ana@example.com' ORDER BY m.rowid");
  // The other one is that of the workspace every new person gets.
  assert.equal(teams.length, 2);
  assert.equal(teams[1].team_id, `team_${workspace}`);
});

test("createTeam gives a team its key, its place, its people and its columns", async () => {
  const { relay, workspace, db } = await setup();
  const people = Array.from({ length: 40 }, (_, i) => `usr_${i}`);
  const sales = await createTeam(db, workspace, { name: "Samples", shipsCode: false }, people);
  assert.deepEqual({ ...sales, id: "" }, { id: "", name: "Samples", key: "SAM2", triage: true, shipsCode: false, position: 1 });
  const design = await createTeam(db, workspace, { name: "Design", key: "ux" }, []);
  assert.deepEqual([design.key, design.position, design.shipsCode], ["UX", 2, true]);
  assert.deepEqual((await teamsOf(db, workspace)).slice(1), [sales, design]);
  assert.equal(rows(relay.sqlite, `SELECT * FROM team_members WHERE team_id = '${sales.id}'`).length, 40);
  const columns = (team: string) => rows(relay.sqlite, `SELECT name, status, hidden FROM board_columns WHERE team_id = '${team}' ORDER BY position`);
  assert.deepEqual(columns(design.id).map(({ name, hidden }) => [name, hidden]), [
    ["Triage", 0], ["Backlog", 0], ["Next", 0], ["Active", 0], ["Blocked", 0], ["Built", 0], ["Released", 0], ["Dropped", 0],
  ]);
  assert.deepEqual(columns(sales.id).filter(({ status }) => ["blocked", "built", "released"].includes(status)).map(({ name, hidden }) => [name, hidden]), [
    ["Blocked", 1], ["Built", 1], ["Done", 0],
  ]);

  // A former key is taken too, or its numbers would lead to two teams.
  relay.sqlite.exec(`INSERT INTO team_keys (workspace_id, team_id, key, current) VALUES ('${workspace}', '${sales.id}', 'OLD', 0)`);
  const before = teamRows(relay.sqlite);
  for (const key of ["sam", "OLD", "1AB", "TOOLONGKEY", "A-B", ""]) {
    await assert.rejects(createTeam(db, workspace, { name: "X", key }, []), /^Error: Invalid key/, key);
  }
  assert.deepEqual(teamRows(relay.sqlite), before);
});

test("joining a team twice is joining it once", async () => {
  const { relay, workspace, db } = await setup();
  for (let i = 0; i < 2; i++) await joinTeam(db, workspace, `team_${workspace}`, "usr_ana");
  assert.equal(rows(relay.sqlite, "SELECT * FROM team_members WHERE user_id = 'usr_ana'").length, 1);
});

test("fifty tickets created at once get fifty different numbers", async () => {
  const { relay, token } = await setup();
  const made = await Promise.all(Array.from({ length: 50 }, (_, i) => relay.call(token, "create_work", { project: "app", type: "task", title: `T${i}` })));
  assert.equal(new Set(made.map(({ data }) => data.number)).size, 50);
  const stored = rows(relay.sqlite, "SELECT number FROM work_items ORDER BY number").map((row) => row.number);
  assert.deepEqual(stored, Array.from({ length: 50 }, (_, i) => i + 1));
});

test("a number is never used again, and a ticket that isn't saved uses none", async () => {
  const { relay, workspace, db, ticket } = await setup();
  await ticket("First");
  const last = await ticket("Second");
  relay.sqlite.prepare("DELETE FROM work_items WHERE id = ?").run(last.id);
  assert.equal((await ticket("Third")).number, "SAM-3");
  const [row] = await db.query.workItems.findMany();
  await assert.rejects(insertNumbered(db, { ...row, teamId: `team_${workspace}` }), "the id is taken");
  assert.equal(await insertNumbered(db, { ...row, id: "wrk_new", teamId: `team_${workspace}` }), 4);
});

test("every reply about a ticket has its number, and a new one's names the team", async () => {
  const { relay, ok, ticket } = await setup();
  const made = await ticket("Search");
  assert.deepEqual(made, { id: made.id, number: "SAM-1", status: "inbox", team: "Sam's workspace", repo: "app" });
  const follow = await ticket("Filters", { followsId: made.id });
  assert.deepEqual(follow, { id: follow.id, number: "SAM-2", status: "inbox", team: "Sam's workspace", repo: "app" });
  assert.deepEqual(await ticket("Filters", { followsId: made.id }), { ...follow, existing: true });

  assert.deepEqual((await ok("list_work", {})).work.map((item: any) => [item.id, item.number]).sort(), [[made.id, "SAM-1"], [follow.id, "SAM-2"]].sort());
  assert.equal((await ok("get_work", { id: made.id })).work.number, "SAM-1");
  const { work } = await ok("claim_work", { id: "SAM-1" });
  assert.deepEqual([work.id, work.number], [made.id, "SAM-1"]);
  assert.equal((await ok("get_now", {})).active.work[0].number, "SAM-1");
  assert.equal((await ok("open_project", { project: "app" })).work[0].number, "SAM-1");

  const numberIn = (items: any[]) => items.find((item) => item.id === made.id).number;
  const get = async (path: string) => json(await relay.api(path));
  assert.equal(numberIn((await get("home")).active), "SAM-1");
  assert.equal(numberIn((await get("repos/app")).items), "SAM-1");
  assert.equal(numberIn(await get("work")), "SAM-1");
  assert.equal(numberIn(await get("search?q=search")), "SAM-1");
  assert.equal((await get(`work/${made.id}`)).item.number, "SAM-1");
  assert.equal((await get(`work/${made.id}/resume`)).item.number, "SAM-1");
  const { repoId } = (await get(`work/${made.id}`)).item;
  const byPerson = await json(await relay.api("work", { method: "POST", body: { repoId, type: "task", title: "Mine" } }));
  assert.equal(byPerson.number, "SAM-3");
});

test("a number works wherever an id does", async () => {
  const { relay, ok, ticket } = await setup();
  const { id } = await ticket("Search");
  for (const form of ["SAM-1", "sam-1", " SAM-1 ", `${LINK}SAM-1`, `${LINK}sam-1?from=inbox#comments`, id, LINK + id]) {
    assert.equal((await ok("get_work", { id: form })).work.id, id, form);
    const child = await ticket(`Child of ${form}`, { parentId: form });
    const follow = await ticket(`Follows ${form}`, { followsId: form });
    const stored = (work: string) => relay.sqlite.prepare("SELECT parent_id, follows_id FROM work_items WHERE id = ?").get(work) as any;
    assert.deepEqual([stored(child.id).parent_id, stored(follow.id).follows_id], [id, id], form);
    // One ticket takes 10 follow-ups.
    relay.sqlite.exec("DELETE FROM work_items WHERE follows_id IS NOT NULL");
  }
  const status = () => (relay.sqlite.prepare("SELECT status FROM work_items WHERE id = ?").get(id) as any).status;
  assert.equal((await ok("claim_work", { id: "sam-1" })).work.id, id);
  await ok("comment_work", { id: "SAM-1", body: "By number" });
  assert.equal((await ok("get_work", { id })).comments[0].body, "By number");
  await ok("leave_handoff", { id: "SAM-1", summary: "Done", nextAction: "None" });
  await ok("resume_work", { id: "SAM-1" });
  await ok("update_progress", { id: "SAM-1", body: "More" });
  await ok("block_work", { id: "SAM-1", reason: "Key" });
  assert.equal(status(), "blocked");
  assert.deepEqual(await ok("update_work", { id: "SAM-1", status: "next" }), { id, status: "next" });
  await ok("mark_built", { id: `${LINK}SAM-1` });
  assert.equal(status(), "built");
  const moved = await ticket("Moved");
  await ok("update_work", { id: moved.number, parentId: "sam-1" });
  assert.equal((relay.sqlite.prepare("SELECT parent_id FROM work_items WHERE id = ?").get(moved.id) as any).parent_id, id);

  const send = async (path: string, body: unknown, method = "POST") => {
    const res = await relay.api(path, { method, body });
    assert.ok(res.ok, `${path} ${res.status}`);
    return json(res);
  };
  assert.equal((await json(await relay.api("work/SAM-1"))).item.id, id);
  assert.equal((await json(await relay.api("work/sam-1"))).item.id, id);
  await send("work/SAM-1", { title: "Renamed", status: "next" }, "PATCH");
  assert.deepEqual([(await ok("get_work", { id })).work.title, status()], ["Renamed", "next"]);
  assert.equal((await send("work/SAM-1/comments", { body: "Hi" })).workItemId, id);
  // The handoff first: the agent above still has the ticket.
  assert.equal((await send("work/SAM-1/handoff", { summary: "Over to you" })).workItemId, id);
  assert.equal((await send("work/SAM-1/claim", {})).workItemId, id);
});

test("the app can name a parent by its number", async () => {
  const { relay, ticket } = await setup();
  const { id } = await ticket("Search");
  const child = await ticket("Filters");
  const { repoId } = (await json(await relay.api("work/SAM-1"))).item;
  const send = (path: string, method: string, body: unknown) => relay.api(path, { method, body });
  const made = await send("work", "POST", { repoId, type: "task", title: "Sort", parentId: "sam-1" });
  assert.deepEqual([made.status, (await json(made)).parentId], [201, id]);
  const parent = () => (relay.sqlite.prepare("SELECT parent_id FROM work_items WHERE id = ?").get(child.id) as any).parent_id;
  assert.equal((await send("work/SAM-2", "PATCH", { parentId: "SAM-1" })).status, 200);
  assert.equal(parent(), id);
  for (const link of [`${LINK}SAM-1`, `${LINK}sam-1?from=inbox`, LINK + id]) {
    relay.sqlite.exec("UPDATE work_items SET parent_id = NULL");
    assert.equal((await send("work/SAM-2", "PATCH", { parentId: link })).status, 200, link);
    assert.equal(parent(), id, link);
    const linked = await send("work", "POST", { repoId, type: "task", title: "Sort", parentId: link });
    assert.deepEqual([linked.status, (await json(linked)).parentId], [201, id], link);
  }
  // Not itself, not one that doesn't exist, and not a project, whatever its slug.
  for (const parentId of ["SAM-2", child.id, `${LINK}SAM-2`, "SAM-99", `${LINK}SAM-99`, "https://relay.test/app/projects/sam-1"]) {
    const res = await send("work/SAM-2", "PATCH", { parentId });
    assert.deepEqual([res.status, await json(res)], [404, { error: "Parent not found" }], parentId);
  }
  assert.equal((await send("work", "POST", { repoId, type: "task", title: "Sort", parentId: "SAM-99" })).status, 404);
  assert.equal(parent(), id);
  assert.equal((await send("work/SAM-2", "PATCH", { parentId: null })).status, 200);
  assert.equal(parent(), null);
});

test("a number leads to its ticket after its team's key changed, and after it moved to another team", async () => {
  const { relay, workspace, db, ok, ticket } = await setup();
  const { id } = await ticket("Search");
  const other = await createTeam(db, workspace, { name: "Design" }, []);
  // As changing a key and moving a ticket will write them.
  relay.sqlite.exec(`UPDATE team_keys SET current = 0 WHERE key = 'SAM';
    INSERT INTO team_keys (workspace_id, team_id, key, current) VALUES ('${workspace}', 'team_${workspace}', 'APP', 1);`);
  for (const number of ["SAM-1", "APP-1"]) assert.deepEqual((({ id, number }) => [id, number])((await ok("get_work", { id: number })).work), [id, "APP-1"]);
  relay.sqlite.exec(`INSERT INTO former_numbers (workspace_id, team_id, number, work_item_id) VALUES ('${workspace}', 'team_${workspace}', 1, '${id}');
    UPDATE work_items SET team_id = '${other.id}', number = 7 WHERE id = '${id}';`);
  for (const number of ["SAM-1", "app-1", "DES-7"]) {
    assert.equal(await ticketId(db, workspace, number), id, number);
    assert.equal((await json(await relay.api(`work/${number}`))).item.number, "DES-7");
  }
  assert.equal(await ticketId(db, workspace, "SAM-7"), null);
  assert.equal(await ticketId(db, workspace, "DES-1"), null);
  // The next ticket doesn't take the number that was left.
  assert.equal((await ticket("Next")).number, "APP-2");
});

test("only fields that hold a ticket's id take a number", async () => {
  const { relay, ok, ticket, token, workspace } = await setup();
  relay.sqlite.exec("UPDATE team_keys SET key = 'APP'");
  await ticket("First");
  const { id: first } = (await ok("get_work", { id: "APP-1" })).work;
  // A project whose slug looks like the ticket's number.
  assert.equal((await ok("create_project", { name: "App 1" })).slug, "app-1");
  assert.equal((await ok("open_project", { project: "app-1" })).project.slug, "app-1");
  await ok("create_work", { project: "https://relay.test/app/projects/app-1", type: "task", title: "In App 1" });
  assert.deepEqual((await ok("list_work", { project: "app-1" })).work.map((item: any) => item.number), ["APP-2"]);
  assert.equal((await json(await relay.api("repos/app-1"))).repo.slug, "app-1");
  // A link to a project is no ticket, whatever its slug.
  assert.equal((await relay.call(token, "update_work", { id: "https://relay.test/app/projects/app-1", title: "Wrong" })).error, "Work item not found");
  const child = { project: "app-1", type: "task", title: "Child", parentId: "https://relay.test/app/projects/app-1" };
  assert.equal((await relay.call(token, "create_work", child)).error, "Parent not found");

  // Notes, rules and pages with such an id, as a copy of Versolle that someone filled by hand could have.
  relay.sqlite.exec(`INSERT INTO notes (id, workspace_id, title, body, created_at, updated_at) VALUES ('app-1', '${workspace}', 'N', 'n', 1, 1);
    INSERT INTO rules (id, workspace_id, title, body, updated_at) VALUES ('app-1', '${workspace}', 'R', 'r', 1);
    INSERT INTO context_pages (id, workspace_id, title, body, updated_at) VALUES ('app-1', '${workspace}', 'C', 'c', 1);`);
  assert.equal((await ok("save_note", { id: "app-1", title: "N", body: "new", scope: "workspace" })).id, "app-1");
  assert.equal((await ok("update_rule", { id: "app-1", body: "new" })).id, "app-1");
  assert.equal((await ok("write_context", { id: "app-1", body: "new" })).id, "app-1");
  await ok("remove_note", { id: "app-1", reason: "Old" });
  assert.equal((await ok("get_work", { id: first })).work.title, "First");
});

test("list_work finds a ticket by its number, also a finished one, before what only has the words", async () => {
  const { relay, token, ok, ticket } = await setup();
  await ok("create_project", { name: "Docs" });
  const { id } = await ticket("Search");
  await ok("update_work", { id, status: "released" });
  const names = (await ticket("Finish what SAM-1 began")).id;
  const found = async (args: Record<string, unknown>, by = token) => {
    const { data, error } = await relay.call(by, "list_work", args);
    assert.equal(error, undefined);
    return data.work.map((item: any) => item.id);
  };
  for (const query of ["SAM-1", "sam-1", " SAM-1 "]) assert.deepEqual(await found({ query }), [id, names], query);
  assert.deepEqual(await found({ query: "SAM-2" }), [names]);
  assert.deepEqual(await found({ query: "SAM-1", offset: 1 }), [names]);
  assert.deepEqual(await found({ query: "SAM-1", project: "app", status: "released", type: "task" }), [id]);
  // Without the status, type or project that the call names, it isn't what was asked for.
  assert.deepEqual(await found({ query: "SAM-1", status: "next" }), []);
  assert.deepEqual(await found({ query: "SAM-1", type: "issue" }), []);
  assert.deepEqual(await found({ query: "SAM-1", project: "docs" }), []);
  // Not a ticket's number, so only words.
  const words = (await ticket("Move to UTF-8")).id;
  assert.deepEqual(await found({ query: "utf-8" }), [words]);

  await relay.devSignIn("ana@example.com", "Ana");
  await relay.addProject();
  assert.deepEqual(await found({ query: "SAM-1" }, (await relay.token()).token), []);
});

test("a number of another workspace is not found", async () => {
  const { relay, token, ticket } = await setup();
  await ticket("Search");
  await relay.devSignIn("ana@example.com", "Ana");
  await relay.addProject();
  const other = (await relay.token()).token;
  for (const id of ["SAM-1", "ANA-1", "ANA-0", "sam", ""]) {
    assert.equal((await relay.call(other, "get_work", { id })).error, "Work item not found", id);
  }
  const fields = { project: "app", type: "task", title: "X" };
  assert.equal((await relay.call(other, "create_work", { ...fields, parentId: "SAM-1" })).error, "Parent not found");
  assert.equal((await relay.call(other, "create_work", { ...fields, followsId: "SAM-1" })).error, "Work item not found");
  const res = await relay.api("work/SAM-1");
  assert.deepEqual([res.status, await json(res)], [404, { error: "Work item not found" }]);
  // Two workspaces can use the same key, and each finds its own.
  relay.sqlite.exec("UPDATE team_keys SET key = 'ENG'");
  const theirs = await relay.call(other, "create_work", fields);
  assert.equal(theirs.data.number, "ENG-1");
  assert.equal((await relay.call(other, "get_work", { id: "ENG-1" })).data.work.id, theirs.data.id);
  assert.equal((await relay.call(token, "get_work", { id: "ENG-1" })).data.work.title, "Search");
});

test("a commit that names its ticket by number goes to that ticket's session, in its own workspace only", async () => {
  const { relay, token, ok, ticket } = await setup();
  const work = [(await ticket("Search")).id, (await ticket("Menu")).id];
  for (const id of work) await ok("claim_work", { id, agent: "Claude Code", machine: "studio" });
  let commits = 0;
  const send = async (by: string, named?: string) => {
    const body = { repo: "https://github.com/acme/app.git", branch: "main", commit: `${++commits}`.padEnd(40, "a"), subject: "Add it", files: ["a.ts"], machine: "studio", work: named };
    return json(await relay.api("checkpoint", { method: "POST", headers: { authorization: `Bearer ${by}` }, body }));
  };
  const saved = () => rows(relay.sqlite, "SELECT sessions.work_item_id AS work, checkpoints.commits FROM checkpoints JOIN sessions ON sessions.id = checkpoints.session_id ORDER BY sessions.started_at, sessions.rowid");
  assert.deepEqual(await send(token), { recorded: false, reason: "More than one session is open here. Name one with: git config relay.work <work item id or number>" });
  for (const named of ["SAM-1", "sam-1", `${LINK}SAM-1`, work[0]]) assert.deepEqual(await send(token, named), { recorded: true, work: work[0] }, named);
  assert.deepEqual(await send(token, "SAM-2"), { recorded: true, work: work[1] });
  // What leads to no ticket is not a reason to guess.
  const none = { recorded: false, reason: "No open session for this repo" };
  for (const named of ["SAM-9", "wrk_gone", "sam", "https://relay.test/app/projects/app"]) assert.deepEqual(await send(token, named), none, named);
  const before = [{ work: work[0], commits: 4 }, { work: work[1], commits: 1 }];
  assert.deepEqual(saved(), before);

  await relay.devSignIn("ana@example.com", "Ana");
  await relay.addProject();
  const other = (await relay.token()).token;
  for (const named of ["SAM-1", `${LINK}SAM-1`, work[0]]) assert.deepEqual(await send(other, named), none, named);
  // The same key in both workspaces: each reaches its own ticket.
  relay.sqlite.exec("UPDATE team_keys SET key = 'ENG'");
  const theirs = (await relay.call(other, "create_work", { project: "app", type: "task", title: "Theirs" })).data.id;
  assert.deepEqual(await send(other, "ENG-1"), none);
  await relay.call(other, "claim_work", { id: theirs });
  assert.deepEqual(await send(other, "ENG-1"), { recorded: true, work: theirs });
  assert.deepEqual(saved().filter((row) => row.work !== theirs), before);
});

test("a read-only connection reads by number and changes nothing", async () => {
  const { relay, ticket } = await setup();
  await ticket("Search");
  const { token } = await relay.token("reader", "read");
  assert.equal((await relay.call(token, "get_work", { id: "SAM-1" })).data.work.number, "SAM-1");
  assert.match((await relay.call(token, "comment_work", { id: "SAM-1", body: "x" })).error!, /read-only/);
});

// What the plugin reports, as in proof-gate.test.mts.
const OLD = "0.1.0"; // the plugin's version from before numbers
let last = 0;
const tick = () => (last = Math.max(Date.now(), last + 1));
const state = (contentId = "content-1") => ({
  repo: "https://github.com/acme/app", branch: "main", commit: "a".repeat(40), commits: [], files: [], uncommitted: [], unpushed: 0, contentId,
});
const passed = (toolUseId = "t1") => ({
  toolUseId, checkId: "test", shown: "pnpm test", core: "pnpm test", subdir: "", kind: "test", full: true, whole: true,
  result: "passed", why: null, contentId: "content-1", listed: null, ranAt: tick(),
});
/** A ticket SAM-1 that a session with this plugin has claimed, tested and handed over. */
async function tested(v: string, requireProof = true) {
  last = 0;
  const made = await setup();
  const { relay, token, ok, ticket } = made;
  assert.equal((await relay.api("repos/app", { method: "PATCH", body: { requireProof } })).status, 200);
  const report = async (over: Record<string, unknown>) => {
    const body = JSON.stringify({ v, agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: tick(), ...over });
    const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }), "agent/report");
    assert.equal(res.status, 200);
  };
  const { id } = await ticket("Search");
  const { session } = await ok("claim_work", { id: "SAM-1" });
  await report({ claimed: { work: id, session }, state: state() });
  await report({ checks: [passed()], state: state() });
  await ok("leave_handoff", { id: "SAM-1", summary: "Done", nextAction: "Ship" });
  const stored = () => relay.sqlite.prepare("SELECT status, proof FROM work_items WHERE id = ?").get(id) as { status: string; proof: string | null };
  return { ...made, id, report, stored };
}
const FINISHES: Array<[string, Record<string, unknown>]> = [
  ["mark_built", {}],
  ["update_work", { status: "built" }],
  ["leave_handoff", { summary: "Done", nextAction: "Ship", status: "built" }],
];

test("a report takes a number for the ticket it vouches for", async () => {
  for (const before of ["SAM-1", "sam-1"]) {
    const { report, ok } = await tested("0.2.0");
    await report({ before, state: state() });
    assert.equal((await ok("mark_built", { id: "SAM-1" })).proof, "Verified. Checks passed on the current code.");
  }
  // One that names no ticket vouches for none.
  const { report, relay, token } = await tested("0.2.0");
  await report({ before: "SAM-9", state: state() });
  assert.match((await relay.call(token, "mark_built", { id: "SAM-1" })).error!, /The latest facts didn't arrive\./);
});

test("with a plugin from before this version, a finish by number that needs proof is refused and names the wrk_ id", async () => {
  for (const [tool, args] of FINISHES) {
    for (const number of ["SAM-1", `${LINK}SAM-1`]) {
      const { relay, token, id, report, ok, stored } = await tested(OLD);
      const { error } = await relay.call(token, tool, { id: number, ...args });
      assert.match(error!, /^Nothing was saved: this repo requires proof/, tool);
      assert.ok(error!.includes(`Name the task by its id, ${id}`), error);
      assert.notEqual(stored().status, "built");
      // By the id it goes as before.
      await report({ before: id, state: state() });
      assert.equal((await ok(tool, { id, ...args })).proof, "Verified. Checks passed on the current code.", tool);
    }
  }
});

test("a status check that an old plugin sent for another call never proves a finish by number", async () => {
  for (const requireProof of [true, false]) {
    for (const [tool, args] of FINISHES) {
      const { relay, token, id, report, stored } = await tested(OLD, requireProof);
      // That call was refused for another reason, and then the code changed. The plugin didn't look again.
      await report({ before: id, state: state() });
      assert.match((await relay.call(token, "update_work", { id, status: "built", type: "bug" })).error!, /^Invalid type/);
      const { data, error } = await relay.call(token, tool, { id: "SAM-1", ...args });
      assert.ok((error ?? data.proof).includes(`Name the task by its id, ${id}`), tool);
      assert.equal(stored().proof && JSON.parse(stored().proof!).verdict, requireProof ? null : "unverified", tool);
    }
  }
});

/** The same ticket, after a session with the old plugin took it over from one with the new plugin, and tested it. */
async function takenOver() {
  const made = await tested("0.2.0");
  const old = (over: Record<string, unknown>) => made.report({ v: OLD, session: "s2", folder: "f2", ...over });
  const { session } = await made.ok("claim_work", { id: "SAM-1", takeover: true });
  await old({ claimed: { work: made.id, session }, state: state() });
  await old({ checks: [passed("t2")], state: state() });
  await made.ok("leave_handoff", { id: "SAM-1", summary: "Done", nextAction: "Ship" });
  last += 1000; // Surely after the claim.
  return { ...made, old };
}

test("a finish by number names the wrk_ id, also when another session on the ticket has a newer plugin", async () => {
  for (const [tool, args] of FINISHES) {
    const { relay, token, ok, id, report, old } = await takenOver();
    await report({ state: state() });
    const { error } = await relay.call(token, tool, { id: "SAM-1", ...args });
    assert.match(error!, /The latest facts didn't arrive\./, tool);
    assert.ok(error!.includes(`Name the task by its id, ${id}`), error);
    assert.ok(!error!.includes("plugin version") && !error!.includes("older"), error);
    await old({ before: id, state: state() });
    assert.equal((await ok(tool, { id, ...args })).proof, "Verified. Checks passed on the current code.", tool);
  }
});

test("the status check of a session with a newer plugin never proves an old one's finish by number", async () => {
  const { relay, token, id, report, stored } = await takenOver();
  // For a call of its own that was refused for another reason. What the old plugin's session has in its folder is unknown.
  await report({ before: "SAM-1", state: state() });
  const { data, error } = await relay.call(token, "mark_built", { id: "SAM-1" });
  assert.equal(data?.proof, undefined);
  assert.ok(error!.includes(`Name the task by its id, ${id}`), error);
  assert.notEqual(stored().status, "built");
});

/** A ticket SAM-1, and agent sessions that work on it. Each has a plugin of its own, and can be a subagent of one. */
async function shared(requireProof = true) {
  last = 0;
  const made = await setup();
  const { relay, token, ok, ticket } = made;
  await relay.api("repos/app", { method: "PATCH", body: { requireProof } });
  const { id } = await ticket("Search");
  await ticket("Another");
  const agent = (v: string, session: string, agentId?: string) => {
    const report = async (over: Record<string, unknown>) => {
      await sleep(2); // Surely after what the others did.
      const body = JSON.stringify({ v, agent: "claude-code", session, agentId, folder: session, machine: "studio", sentAt: tick(), ...over });
      const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }), "agent/report");
      assert.equal(res.status, 200);
    };
    const claim = async (number = "SAM-1") => {
      await sleep(2);
      const { work, session } = await ok("claim_work", { id: number, takeover: true });
      return { work: work.id, session };
    };
    return {
      report,
      claimUnheard: claim,
      claim: async (number?: string) => report({ claimed: await claim(number), state: state() }),
      test: () => report({ checks: [passed(`${session}-${agentId}`)], state: state() }),
      check: () => {
        last += 1000; // Surely after any claim: the server allows for how late the first one was reported.
        return report({ before: "SAM-1", state: state() });
      },
      end: () => report({ stopped: "ended" }),
    };
  };
  const handOff = () => ok("leave_handoff", { id: "SAM-1", summary: "Done", nextAction: "Ship" });
  const finish = () => relay.call(token, "mark_built", { id: "SAM-1" });
  /** A finish by number that nothing proves, and that tells how to prove it. */
  const isDoubted = async (what: string) => {
    const { data, error } = await finish();
    const said = error ?? data.proof;
    assert.match(said, /Unverified|^Nothing was saved/, what);
    assert.ok(said.includes(`Name the task by its id, ${id}`), `${what}: ${said}`);
  };
  return { ...made, id, agent, handOff, finish, isDoubted };
}
const NEW = "0.2.0";
const VERIFIED = "Verified. Checks passed on the current code.";

test("a session's check never proves a finish by number while one that sent none can be the caller", async () => {
  type Scene = Awaited<ReturnType<typeof shared>>;
  const scenes: Record<string, (scene: Scene) => Promise<void>> = {
    "the old one took over, and its claim never arrived": async ({ agent, handOff }) => {
      const mine = agent(NEW, "s1");
      await mine.claim();
      await mine.test();
      await agent(OLD, "s2").claimUnheard();
      await handOff();
      await mine.check();
    },
    "the old one had it before, and its claim never arrived": async ({ agent, handOff }) => {
      await agent(OLD, "s2").claimUnheard();
      const mine = agent(NEW, "s1");
      await mine.claim();
      await mine.test();
      await handOff();
      await mine.check();
    },
    "the old one took over, and has another ticket since": async ({ agent, handOff }) => {
      const [mine, old] = [agent(NEW, "s1"), agent(OLD, "s2")];
      await mine.claim();
      await mine.test();
      await old.claim();
      await handOff();
      await old.claim("SAM-2");
      await mine.check();
    },
    "the old one had it before, and has another ticket since": async ({ agent, handOff }) => {
      const [mine, old] = [agent(NEW, "s1"), agent(OLD, "s2")];
      await old.claim();
      await old.claim("SAM-2");
      await mine.claim();
      await mine.test();
      await handOff();
      await mine.check();
    },
    "the old one's helper had it before, and only the helper ended": async ({ agent, handOff }) => {
      const helper = agent(OLD, "s2", "helper");
      await helper.claim();
      await helper.end();
      const mine = agent(NEW, "s1");
      await mine.claim();
      await mine.test();
      await handOff();
      await mine.check();
    },
    "the one that holds it has a new plugin, which held its check back": async ({ agent, handOff }) => {
      const [mine, other] = [agent(NEW, "s1"), agent(NEW, "s2")];
      await mine.claim();
      await mine.test();
      await other.claim();
      await handOff();
      await mine.check();
    },
  };
  for (const [what, play] of Object.entries(scenes)) {
    for (const requireProof of [true, false]) {
      const scene = await shared(requireProof);
      await play(scene);
      await scene.isDoubted(what);
    }
  }
});

test("a session with a new plugin finishes by number what an old one left", async () => {
  for (const requireProof of [true, false]) {
    // The old session ended, or went on with the new plugin.
    for (const how of ["ended", "helper", "upgraded"]) {
      const { agent, handOff, finish } = await shared(requireProof);
      const old = agent(OLD, "s1", how === "helper" ? "helper" : undefined);
      await old.claim();
      await old.test();
      await handOff();
      if (how !== "upgraded") await old.end();
      const mine = agent(NEW, how === "ended" ? "s2" : "s1");
      await mine.report({ state: state() });
      await mine.claim();
      await mine.test();
      await handOff();
      await mine.check();
      assert.equal((await finish()).data?.proof, VERIFIED, how);
    }
  }
});

test("a person's claim in the app doesn't stop a finish by number", async () => {
  const { relay, agent, handOff, finish } = await shared();
  const mine = agent(NEW, "s1");
  await mine.claim();
  await mine.test();
  await handOff();
  assert.equal((await relay.api("work/SAM-1/claim", { method: "POST", body: {} })).status, 201);
  await mine.check();
  assert.equal((await finish()).data?.proof, VERIFIED);
});

test("the hint to use the id is left out where the id changes nothing", async () => {
  // No session reports on this ticket, and the project doesn't ask for proof.
  const { ok, ticket } = await setup();
  await ticket("Search");
  await ok("leave_handoff", { id: "SAM-1", summary: "Done", nextAction: "Ship" });
  const { proof } = await ok("mark_built", { id: "SAM-1" });
  assert.match(proof, /^No proof recorded\./);
  assert.ok(!proof.includes("Name the task"), proof);

  // A built ticket keeps its verdict when it is released.
  for (const requireProof of [false, true]) {
    const { relay, token, ok } = await tested("0.2.0", false);
    assert.match((await ok("mark_built", { id: "SAM-1" })).proof, /Name the task by its id/);
    await relay.api("repos/app", { method: "PATCH", body: { requireProof } });
    const { data, error } = await relay.call(token, "update_work", { id: "SAM-1", status: "released" });
    const said = requireProof ? error! : data.proof;
    assert.match(said, /The latest facts didn't arrive\./);
    assert.ok(!said.includes("Name the task"), said);
  }
});

test("a refusal names the id only where that helps", async () => {
  const { relay, token, id, report } = await tested("0.2.0");
  await report({ before: "SAM-1", state: state("content-2") });
  const { error } = await relay.call(token, "mark_built", { id: "SAM-1" });
  assert.match(error!, /Code changed after the last passing check/);
  assert.ok(!error!.includes(id));
  // Nobody knows which plugin a session has whose claim never arrived.
  const other = await setup();
  await other.relay.api("repos/app", { method: "PATCH", body: { requireProof: true } });
  const made = await other.ticket("Search");
  await other.ok("leave_handoff", { id: "SAM-1", summary: "Done", nextAction: "Ship" });
  assert.ok((await other.relay.call(other.token, "mark_built", { id: "SAM-1" })).error!.includes(`Name the task by its id, ${made.id}`));
  assert.ok(!(await other.relay.call(other.token, "mark_built", { id: made.id })).error!.includes("Name the task"));
});

// Managing teams.

const TAKEN = (key: string) => `Invalid key: ${key} is or was another team's key`;

test("a key is unique, former keys included, and can be changed back", async () => {
  const { done, refused, ticket, all, first } = await samsTeams();
  const { id } = await ticket();
  assert.equal((await done("teams/SAM", "PATCH", { key: " eng " })).key, "ENG");
  await done("teams", "POST", { name: "Design" });
  assert.deepEqual(await refused("teams/DES", "PATCH", { key: "SAM" }), [400, TAKEN("SAM")]);
  assert.deepEqual(await refused("teams/DES", "PATCH", { key: "eng" }), [400, TAKEN("ENG")]);
  assert.deepEqual(await refused("teams", "POST", { name: "Sales", key: "SAM" }), [400, TAKEN("SAM")]);
  for (const key of ["1AB", "TOOLONGKEY", "A-B", "", 7]) {
    assert.deepEqual(await refused("teams/ENG", "PATCH", { key }), [400, "Invalid key: use 1 to 7 letters or digits, starting with a letter"], String(key));
  }
  for (const key of ["PLAT", "ENG", "ENG"]) {
    assert.equal((await done(`teams/${first}`, "PATCH", { key })).key, key);
    for (const number of ["SAM-1", "eng-1", "ENG-1"]) assert.deepEqual((({ id, number }) => [id, number])((await done(`work/${number}`)).item), [id, `${key}-1`], number);
  }
  assert.equal((await done("work/PLAT-1")).item.id, id);
  assert.deepEqual(all("SELECT key, current FROM team_keys WHERE team_id = ? ORDER BY key", first), [{ key: "ENG", current: 1 }, { key: "PLAT", current: 0 }, { key: "SAM", current: 0 }]);
  assert.equal((await ticket("Next")).number, "ENG-2");
});

test("a key that another team takes at the same moment changes nothing", async () => {
  const { done, refused, rightBefore, all, workspace } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const before = all("SELECT * FROM teams");
  const other = rightBefore(/^insert into "team_keys"/i, () => all("INSERT INTO team_keys (workspace_id, team_id, key, current) VALUES (?, 'team_x', 'ENG', 0)", workspace));
  assert.deepEqual(await refused("teams/DES", "PATCH", { key: "ENG", name: "Engineering" }), [400, TAKEN("ENG")]);
  other();
  assert.deepEqual(all("SELECT * FROM teams"), before);
  assert.equal((await done("teams/DES")).team.key, "DES");
});

test("two teams made at once with one suggested key both get one, and a typed key goes to one of them", async () => {
  const { workspace, db, all } = await samsTeams();
  const made = await Promise.all(["Design", "Desk", "Desserts"].map((name) => createTeam(db, workspace, { name }, [])));
  assert.deepEqual(made.map((team) => team.key).sort(), ["DES", "DES2", "DES3"]);
  const typed = await Promise.allSettled(["Ops", "Operations"].map((name) => createTeam(db, workspace, { name, key: "OPS" }, [])));
  assert.deepEqual(typed.map((one) => (one.status === "fulfilled" ? one.value.key : one.reason.message)).sort(), [TAKEN("OPS"), "OPS"]);
  assert.equal(all("SELECT id FROM teams").length, 5);
  assert.equal(all("SELECT id FROM board_columns").length, 40);
});

test("a team is found by its key, a former key or its id", async () => {
  const { done, refused, first } = await samsTeams();
  await done("teams/SAM", "PATCH", { key: "ENG" });
  for (const given of ["ENG", "eng", "SAM", "sam", first]) assert.deepEqual((await done(`teams/${given}`)).team.id, first, given);
  for (const given of ["DES", "team_x", "ENG-1"]) assert.deepEqual(await refused(`teams/${given}`, "GET"), [404, "Team not found"], given);
});

test("a team that ships no code starts with Blocked and Built hidden and Released called Done", async () => {
  const { done, refused, all, relay } = await samsTeams();
  const sales = await done("teams", "POST", { name: " Sales ", shipsCode: false });
  assert.deepEqual({ ...sales, id: "" }, { id: "", name: "Sales", key: "SAL", triage: true, shipsCode: false, position: 1 });
  const { columns } = await done("teams/SAL");
  assert.deepEqual(columns.filter((column: any) => column.hidden).map((column: any) => column.name), ["Blocked", "Built"]);
  assert.equal(columns.find((column: any) => column.status === "released").name, "Done");
  // Whoever makes a team is in it.
  assert.deepEqual(all("SELECT user_id FROM team_members WHERE team_id = ?", sales.id), [{ user_id: relay.user().id }]);
  for (const name of ["", "  ", undefined, 5, "x".repeat(101)]) assert.equal((await refused("teams", "POST", { name }))[0], 400, String(name));
  assert.equal((await refused("teams", "POST", { name: "Ops", shipsCode: "no" }))[0], 400);
});

test("a team is renamed, and what a change leaves out stays", async () => {
  const { done, refused } = await samsTeams();
  const before = (await done("teams/SAM")).team;
  assert.deepEqual(await done("teams/SAM", "PATCH", { name: " Engineering " }), { ...before, name: "Engineering" });
  assert.deepEqual(await done("teams/SAM", "PATCH", {}), { ...before, name: "Engineering" });
  for (const change of [{ name: " " }, { name: 5 }, { triage: "no" }, { position: -1 }, { position: 1.5 }, { position: "2" }]) {
    const [status, error] = await refused("teams/SAM", "PATCH", { name: "Not saved", ...change });
    assert.equal(status, 400, JSON.stringify(change));
    assert.match(error, /^Invalid (name|triage|position)/);
  }
  assert.equal((await done("teams/SAM")).team.name, "Engineering");
});

test("turning triage off moves its tickets to Backlog", async () => {
  const { done, ticket, place, history, row } = await samsTeams();
  const waiting = [(await ticket("One", { status: "inbox" })).id, (await ticket("Two", { status: "inbox" })).id];
  const next = (await ticket("Three")).id;
  await done("teams", "POST", { name: "Design" });
  const theirs = (await ticket("Four", { status: "inbox" })).id;
  await done(`work/${theirs}`, "PATCH", { team: "DES" });
  const before = row(waiting[0]);
  assert.equal((await done("teams/SAM", "PATCH", { triage: false })).triage, false);
  for (const id of waiting) {
    assert.deepEqual(place(id), ["backlog", "Backlog"]);
    assert.deepEqual(history(id), ["Sam: Created task", "Sam: Moved to backlog"]);
  }
  assert.deepEqual({ ...row(waiting[0]), status: before.status, column_id: before.column_id, place: before.place }, before);
  assert.deepEqual([place(next), history(next).length, place(theirs)], [["next", "Next"], 1, ["inbox", "Triage"]]);
  // On again moves nothing back.
  await done("teams/SAM", "PATCH", { triage: true });
  assert.deepEqual(place(waiting[0]), ["backlog", "Backlog"]);
});

test("a ticket sent to Triage or created at the moment it is turned off lands in Backlog", async () => {
  const { all, done, ok, ticket, place, history, rightBefore, first } = await samsTeams();
  const off = () => all("UPDATE teams SET triage = 0 WHERE id = ?", first);
  const { id } = await ticket();
  const sent = rightBefore(/^update "work_items"/i, off);
  assert.equal((await ok("update_work", { id, status: "inbox" })).status, "backlog");
  sent();
  assert.deepEqual(place(id), ["backlog", "Backlog"]);
  assert.match(history(id).at(-1)!, /Moved to backlog$/);

  await done("teams/SAM", "PATCH", { triage: true });
  const created = rightBefore(/^insert into "work_items"/i, off);
  const made = await ok("create_work", { project: "app", type: "task", title: "Found" });
  created();
  assert.equal(made.status, "backlog");
  assert.deepEqual(place(made.id), ["backlog", "Backlog"]);
});

test("a team is put in another place among the teams, and a repo without a team stays with the one that was first", async () => {
  const { done, all, app, first } = await samsTeams();
  for (const name of ["Design", "Ops"]) await done("teams", "POST", { name });
  const order = async () => (await done("teams")).map((team: any) => [team.key, team.position]);
  assert.equal(all("SELECT team_id FROM projects")[0].team_id, null);
  assert.equal((await done("teams/OPS", "PATCH", { position: 0 })).position, 0);
  assert.deepEqual(await order(), [["OPS", 0], ["SAM", 1], ["DES", 2]]);
  assert.equal(all("SELECT team_id FROM projects WHERE id = ?", app)[0].team_id, first);
  await done("teams/OPS", "PATCH", { position: 1 });
  assert.deepEqual(await order(), [["SAM", 0], ["OPS", 1], ["DES", 2]]);
  await done("teams/SAM", "PATCH", { position: 99 });
  assert.deepEqual(await order(), [["OPS", 0], ["DES", 1], ["SAM", 2]]);
});

test("anyone joins and leaves a team, and me says which are theirs and how many tickets wait there", async () => {
  const { done, refused, ticket, relay, workspace, all } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  for (const title of ["One", "Two", "Three"]) await ticket(title, { status: "inbox" });
  await done("work/SAM-3", "PATCH", { team: "DES" });
  const teams = async () => (await done("me")).teams.map((team: any) => [team.key, team.mine, team.inTriage]);
  assert.deepEqual(await teams(), [["SAM", true, 2], ["DES", true, 1]]);
  const { id, ...rest } = (await done("me")).teams[1];
  assert.deepEqual(rest, { name: "Design", key: "DES", triage: true, shipsCode: true, position: 1, mine: true, inTriage: 1 });
  assert.deepEqual(await done("teams"), (await done("me")).teams);

  for (let i = 0; i < 2; i++) await done("teams/DES/members/me", "DELETE");
  // Another team's tickets aren't counted while they aren't in the sidebar.
  assert.deepEqual(await teams(), [["SAM", true, 2], ["DES", false, 0]]);
  await done("teams/SAM/members/me", "DELETE");
  assert.deepEqual(await teams(), [["SAM", false, 2], ["DES", false, 1]], "in no team, all of them show");
  for (let i = 0; i < 2; i++) await done("teams/des/members/me", "POST");
  assert.deepEqual(await teams(), [["SAM", false, 0], ["DES", true, 1]]);
  assert.deepEqual(await refused("teams/NONE/members/me", "POST"), [404, "Team not found"]);
  assert.deepEqual(await refused("teams/NONE/members/me", "DELETE"), [404, "Team not found"]);

  // Someone else's membership is their own.
  await relay.devSignIn("ana@example.com", "Ana");
  await relay.joinWorkspace(workspace);
  assert.deepEqual(await teams(), [["SAM", false, 2], ["DES", false, 1]]);
  await done("teams/SAM/members/me", "POST");
  assert.equal(all("SELECT * FROM team_members WHERE team_id = ?", `team_${workspace}`).length, 1);
});

test("someone who is removed from the workspace is in none of its teams, also after they come back", async () => {
  const { relay, done, all, workspace, first } = await samsTeams();
  await relay.devSignIn("ana@example.com", "Ana");
  const ana = (await done("me")).user.id as string;
  const teamsOfAna = () => all("SELECT workspace_id, team_id FROM team_members WHERE user_id = ? ORDER BY team_id", ana);
  const own = teamsOfAna();
  await relay.joinWorkspace(workspace);
  await done("teams", "POST", { name: "Design" });
  await done(`teams/${first}/members/me`, "POST");
  assert.equal(teamsOfAna().length, own.length + 2);

  await relay.devSignIn("sam@example.com", "Sam");
  const sams = all("SELECT team_id FROM team_members WHERE workspace_id = ? AND user_id != ?", workspace, ana);
  const [member] = all("SELECT id FROM members WHERE workspace_id = ? AND user_id = ?", workspace, ana);
  await done(`members/${member.id}`, "DELETE");
  assert.deepEqual(teamsOfAna(), own, "Ana's own workspace's team stays");
  assert.deepEqual(all("SELECT team_id FROM team_members WHERE workspace_id = ?", workspace), sams);
});

test("a plain member manages teams and columns, but deletes no team", async () => {
  const { done, refused, relay, workspace, all } = await samsTeams();
  await relay.devSignIn("ana@example.com", "Ana");
  await relay.joinWorkspace(workspace);
  await done("teams", "POST", { name: "Design" });
  await done("teams/DES", "PATCH", { name: "Product design", triage: false });
  const { id } = await done("teams/DES/columns", "POST", { name: "In review", status: "built" });
  await done(`columns/${id}`, "PATCH", { name: "In QA" });
  await done(`columns/${id}`, "DELETE");
  assert.deepEqual(await refused("teams/DES", "DELETE", { moveTo: "SAM" }), [403, "Only owners can delete a team"]);
  assert.equal(all("SELECT id FROM teams WHERE workspace_id = ?", workspace).length, 2);
});

test("another workspace's team or column is not found", async () => {
  const { done, refused, relay, all, first, workspace } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const { id: column } = await done("teams/DES/columns", "POST", { name: "Soon", status: "next" });
  const tables = ["teams", "team_keys", "team_members", "board_columns", "work_items"];
  const theirs = () => tables.map((table) => all(`SELECT * FROM ${table} WHERE workspace_id = ? ORDER BY 1, 2, 3`, workspace));
  const before = theirs();
  await relay.devSignIn("ana@example.com", "Ana");
  const mine = await done("work", "POST", { type: "task", title: "Mine" });
  for (const team of ["DES", first]) {
    const asks: Array<[string, string, unknown?]> = [
      [`teams/${team}`, "GET"], [`teams/${team}`, "PATCH", { name: "Mine" }], [`teams/${team}`, "DELETE", { moveTo: "ANA" }],
      [`teams/${team}/members/me`, "POST"], [`teams/${team}/members/me`, "DELETE"], [`teams/${team}/columns`, "POST", { name: "X", status: "next" }],
      [`work/${mine.id}`, "PATCH", { team }],
    ];
    for (const [path, method, body] of asks) assert.deepEqual(await refused(path, method, body), [404, "Team not found"], `${method} ${path}`);
  }
  await done("teams", "POST", { name: "Ops" });
  assert.deepEqual(await refused("teams/OPS", "DELETE", { moveTo: first }), [404, "Team not found"]);
  assert.deepEqual(await refused(`columns/${column}`, "PATCH", { name: "Mine" }), [404, "Column not found"]);
  assert.deepEqual(await refused(`columns/${column}`, "DELETE"), [404, "Column not found"]);
  assert.deepEqual(await refused(`work/${mine.id}`, "PATCH", { columnId: column }), [404, "Column not found"]);
  assert.deepEqual(theirs(), before);
  assert.deepEqual((await done("teams")).map((team: any) => team.key), ["ANA", "OPS"]);
});

test("a team's page has its columns, its open tickets of every repo, the 50 latest finished ones and how many there are", async () => {
  const { done, ticket, all } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const site = await done("repos", "POST", { name: "Site" });
  const open = [(await ticket("One")).id, (await ticket("Two", { repoId: site.id, status: "inbox" })).id, (await ticket("Three", { repoId: null, team: "SAM" })).id];
  const released: string[] = [];
  for (let n = 0; n < 55; n++) released.push((await ticket(`Released ${n}`, { status: "released" })).id);
  released.forEach((id, n) => all("UPDATE work_items SET updated_at = ? WHERE id = ?", n, id));
  const dropped = (await ticket("Dropped", { status: "dropped" })).id;
  const { id: theirs } = await ticket("Theirs");
  await done(`work/${theirs}`, "PATCH", { team: "DES" });

  const page = await done("teams/SAM");
  assert.deepEqual(Object.keys(page), ["team", "columns", "items", "closed", "closedByColumn"]);
  assert.deepEqual([page.team.key, page.columns.length, page.columns.every((column: any) => column.teamId === page.team.id)], ["SAM", 8, true]);
  assert.deepEqual(page.items.map((item: any) => item.id), [...open, ...released.slice(5).reverse(), dropped]);
  assert.deepEqual(page.closed, { released: 55, dropped: 1 });
  assert.equal(page.items[0].number, "SAM-1");
  assert.deepEqual((await done("teams/DES")).items.map((item: any) => item.id), [theirs]);
});

test("nothing on teams reads finished tickets it doesn't show, or goes through other customers' rows", async () => {
  const { relay, done, ticket, plansOf, db, workspace } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const { id: column } = await done("teams/DES/columns", "POST", { name: "Soon", status: "next" });
  for (const status of ["inbox", "next", "released"]) await ticket(status, { status });
  const asks: Array<[string, () => Promise<unknown>]> = [
    ["me", () => done("me")],
    ["the teams", () => done("teams")],
    ["a team", () => done("teams/SAM")],
    ["a key", () => done("teams/DES", "PATCH", { key: "UX", triage: false, position: 0 })],
    ["joining", () => done("teams/DES/members/me", "POST")],
    ["leaving", () => done("teams/DES/members/me", "DELETE")],
    ["a column's place", () => done(`columns/${column}`, "PATCH", { name: "Later", position: 0 })],
    ["another column", () => done(`work/SAM-2`, "PATCH", { team: "DES", columnId: column })],
    ["a column gone", () => done(`columns/${column}`, "DELETE")],
    ["another team", () => done("work/UX-1", "PATCH", { team: "SAM" })],
    ["every column", () => columnsOf(db, workspace)],
    ["a team gone", () => done("teams/UX", "DELETE", { moveTo: "SAM" })],
  ];
  // What was there before teams: members and tokens of a user, and so on.
  const ours = /\b(teams|team_keys|team_members|board_columns|former_numbers|work_items)\b/;
  for (const [name, ask] of asks) {
    const plans = (await plansOf(ask)).filter(({ sql }) => ours.test(sql));
    assert.ok(plans.length, name);
    for (const { sql, plan } of plans) {
      assert.deepEqual(scans(plan), [], `${name}\n${sql}\n${plan.join("\n")}`);
      assert.deepEqual(plan.filter((step) => /work_items .*\(workspace_id=\?\)/.test(step)), [], `${name}\n${sql}`);
    }
  }
  await relay.settled();
  const page = (await plansOf(() => done("teams/SAM"))).filter(({ sql }) => /from "work_items"/.test(sql) && !/"work_items"\."id" (in|=)/.test(sql));
  assert.ok(page.some(({ plan }) => plan.some((step) => /idx_work_team \(team_id=\? AND status=\?/.test(step))));
});
