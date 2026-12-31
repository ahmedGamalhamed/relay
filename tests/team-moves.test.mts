// Moving a ticket to another team, and deleting a team with all that is in it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { samsTeams } from "./support/teams.mts";

const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { ensureSchema } = await import("../apps/web/src/db/migrate.ts");
const { workItems } = await import("../apps/web/src/db/schema.ts");
const { deleteTeam } = await import("../apps/web/src/lib/team-moves.ts");
const { createTeam, findTeam, teamsOf } = await import("../apps/web/src/lib/teams.ts");
const { changeTicket } = await import("../apps/web/src/lib/ticket-change.ts");
const { updateWorkItem } = await import("../apps/web/src/lib/work.ts");

const SAM = { type: "human" as const, name: "Sam" };

/** Sam's workspace with a second team, Design (DES). */
async function setup() {
  const made = await samsTeams();
  const { db, done, workspace, call, token } = made;
  const design = await done("teams", "POST", { name: "Design" });
  const item = async (id: string) => (await db.select().from(workItems)).find((one) => one.id === id)!;
  const move = async (id: string, team: string) => (await changeTicket(db, { id }, { team: await findTeam(db, workspace, team) }, SAM))!.number!;
  const report = async (over: Record<string, unknown>) => {
    const body = JSON.stringify({ v: "0.2.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: Date.now(), ...over });
    const res = await handleApi(new Request("https://relay.test/api/agent/report", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }), "agent/report");
    assert.equal(res.status, 200);
  };
  const { id: userId } = (await done("me")).user;
  /** What an agent's tool does with a change of a ticket. */
  const asAgent = (id: string, change: Parameters<typeof updateWorkItem>[4]) => updateWorkItem(db, workspace, id, { type: "agent", name: "Codex", userId }, change);
  /** All that a move writes. */
  const stored = () => ["work_items", "former_numbers", "activity", "teams", "sessions"].map((table) => made.all(`SELECT * FROM ${table} ORDER BY rowid`));
  return { ...made, design, item, move, report, call, asAgent, stored };
}

test("a moved ticket gets a new number and keeps every old one", async () => {
  const { done, ticket, move, ok, history, all } = await setup();
  const { id } = await ticket();
  await ticket("Second");
  assert.equal(await move(id, "DES"), "DES-1");
  assert.equal(await move(id, "SAM"), "SAM-3");
  assert.equal(await move(id, "SAM"), "SAM-3", "it is there already");
  for (const number of ["SAM-1", "DES-1", "SAM-3", "sam-1"]) {
    const { item } = await done(`work/${number}`);
    assert.deepEqual([item.id, item.number], [id, "SAM-3"], number);
    assert.equal((await ok("get_work", { id: number })).work.id, id);
  }
  assert.deepEqual(history(id), ["Sam: Created task", "Sam: Moved from SAM-1 to Design as DES-1", "Sam: Moved from DES-1 to Sam's workspace as SAM-3"]);
  assert.equal(all("SELECT * FROM former_numbers").length, 2);
  // Numbers that were left are never given again.
  assert.equal((await ticket("Third")).number, "SAM-4");
});

test("a moved ticket lands in the new team's first column of its status, with proof and merge untouched", async () => {
  const { done, ticket, ok, row, place, all, app } = await setup();
  await done("teams/DES/columns", "POST", { name: "In review", status: "built" });
  const review = (await done("teams/DES")).columns.find((column: any) => column.name === "In review").id;
  await done(`columns/${review}`, "PATCH", { position: 0 });
  const parent = await ticket("Parent");
  const { id } = await ticket("Search", { parentId: parent.id, assigneeId: (await done("me")).user.id });
  const follow = await ok("create_work", { project: "app", type: "task", title: "Later", followsId: id });
  await ok("claim_work", { id });
  await ok("leave_handoff", { id, summary: "Done" });
  await ok("mark_built", { id });
  all("UPDATE work_items SET merged_at = 5, merged_pr = 34, merged_url = 'u', merge_acted = 'built', merge_basis = 'b', merge_checked_at = 6 WHERE id = ?", id);
  const { team_id, number, column_id, place: from, updated_at, ...before } = row(id);
  assert.ok(before.proof);
  const sessions = all("SELECT * FROM sessions");
  await done(`work/${id}`, "PATCH", { team: "des" });
  assert.deepEqual(place(id), ["built", "In review"]);
  const { team_id: _, number: __, column_id: ___, place: to, updated_at: ____, ...after } = row(id);
  assert.deepEqual(after, before);
  assert.ok(to < from, "at the top of the new column");
  assert.deepEqual([after.project_id, after.parent_id, row(follow.id).follows_id], [app, parent.id, id]);
  assert.deepEqual(all("SELECT * FROM sessions"), sessions);
});

test("an agent that holds a ticket goes on with it after it moved, by the id and the old number", async () => {
  const { ticket, move, ok, call, report, row, place, all } = await setup();
  const { id } = await ticket();
  const { session } = await ok("claim_work", { id, agent: "Claude Code" });
  const state = { repo: "https://github.com/acme/app", branch: "main", commit: "a".repeat(40), commits: [], files: [], uncommitted: [], unpushed: 0, contentId: "c1" };
  const passed = { toolUseId: "t1", checkId: "test", shown: "pnpm test", core: "pnpm test", subdir: "", kind: "test", full: true, whole: true, result: "passed", why: null, contentId: "c1", listed: null, ranAt: Date.now() };
  await report({ claimed: { work: id, session }, state });
  await move(id, "DES");
  assert.deepEqual(all("SELECT status FROM sessions"), [{ status: "active" }]);
  assert.match((await call("claim_work", { id, agent: "Codex" })).error!, /Claude Code/);
  await report({ checks: [passed], state });
  await ok("leave_handoff", { id: "SAM-1", summary: "x", nextAction: "y" });
  await report({ before: id, state });
  assert.equal((await ok("mark_built", { id })).proof, "Verified. Checks passed on the current code.");
  assert.deepEqual([place(id), JSON.parse(row(id).proof).verdict], [["built", "Built"], "verified"]);
});

test("a ticket in Triage moved to a team without triage lands in Backlog", async () => {
  const { done, ticket, place, history } = await setup();
  await done("teams/DES", "PATCH", { triage: false });
  const { id } = await ticket("Found", { status: "inbox" });
  assert.deepEqual(await done(`work/${id}`, "PATCH", { team: "DES" }), { ok: true, number: "DES-1" });
  assert.deepEqual(place(id), ["backlog", "Backlog"]);
  assert.deepEqual(history(id).slice(1), ["Sam: Moved from SAM-1 to Design as DES-1", "Sam: Moved to backlog"]);
});

test("a move goes by the ticket and the team as they are when it is written", async () => {
  const { all, ticket, move, place, rightBefore, design, item, db, first } = await setup();
  const waiting = await ticket("Found", { status: "inbox" });
  const off = rightBefore(/former_numbers/, () => all("UPDATE teams SET triage = 0 WHERE id = ?", design.id));
  assert.equal(await move(waiting.id, "DES"), "DES-1");
  off();
  assert.deepEqual(place(waiting.id), ["backlog", "Backlog"]);

  const { id } = await ticket();
  const built = rightBefore(/former_numbers/, () => all("UPDATE work_items SET status = 'active', column_id = ? WHERE id = ?", `col_${first}_active`, id));
  assert.equal(await move(id, "DES"), "DES-2");
  built();
  assert.deepEqual(place(id), ["active", "Active"]);

  // The team is deleted at that moment.
  const last = await ticket("Third");
  const [read, team] = [await item(last.id), { ...design }];
  const gone = rightBefore(/former_numbers/, () => all("UPDATE teams SET position = 1000000000 WHERE id = ?", design.id));
  await assert.rejects(changeTicket(db, read, { team }, SAM), /^Error: Team not found$/);
  gone();
  assert.deepEqual([(await item(last.id)).teamId, all("SELECT * FROM former_numbers WHERE work_item_id = ?", last.id)], [first, []]);
});

test("a status given while the ticket moves lands in the new team's column", async () => {
  const { all, ticket, ok, place, rightBefore, design } = await setup();
  all("UPDATE teams SET triage = 0 WHERE id = ?", design.id);
  const { id } = await ticket();
  const moved = rightBefore(/^update "work_items"/i, () => all("UPDATE work_items SET team_id = ?, number = 1, column_id = ? WHERE id = ?", design.id, `col_${design.id}_next`, id));
  assert.equal((await ok("update_work", { id, status: "inbox" })).status, "backlog");
  moved();
  assert.deepEqual(place(id), ["backlog", "Backlog"]);
});

test("many tickets moved at once get different numbers, and one that is moved twice at once gets one", async () => {
  const { ticket, move, all } = await setup();
  const { id } = await ticket();
  assert.deepEqual(await Promise.all([move(id, "DES"), move(id, "DES")]), ["DES-1", "DES-1"]);
  assert.deepEqual([all("SELECT number FROM former_numbers"), all("SELECT last_number FROM teams ORDER BY position")], [[{ number: 1 }], [{ last_number: 1 }, { last_number: 1 }]]);
  const ids: string[] = [];
  for (let n = 0; n < 12; n++) ids.push((await ticket(`T${n}`)).id);
  const numbers = await Promise.all(ids.map((id) => move(id, "DES")));
  assert.deepEqual(numbers.map((number) => Number(number.split("-")[1])).sort((a, b) => a - b), Array.from({ length: 12 }, (_, n) => n + 2));
});

test("a ticket's team, column and status are set in one call, and never left in another team's column", async () => {
  const { done, refused, ticket, place, row, history } = await setup();
  const review = (await done("teams/DES/columns", "POST", { name: "In review", status: "built" })).id;
  const { id } = await ticket();
  assert.deepEqual(await refused(`work/${id}`, "PATCH", { columnId: review }), [400, "Invalid column: it belongs to another team"]);
  const ours = row(id).column_id;
  assert.deepEqual(await refused(`work/${id}`, "PATCH", { team: "DES", columnId: ours, title: "Not saved" }), [400, "Invalid column: it belongs to another team"]);
  assert.deepEqual(await refused(`work/${id}`, "PATCH", { team: "DES", columnId: review, status: "next" }), [400, "Invalid column: In review isn't a column for next"]);
  assert.deepEqual(await refused(`work/${id}`, "PATCH", { team: "NONE" }), [404, "Team not found"]);
  assert.deepEqual([row(id).title, row(id).number, history(id).length], ["Search", 1, 1], "nothing was saved");

  assert.deepEqual(await done(`work/${id}`, "PATCH", { team: "DES", columnId: review, title: "Find" }), { ok: true, number: "DES-1" });
  assert.deepEqual([place(id), row(id).title, JSON.parse(row(id).proof).verdict], [["built", "In review"], "Find", "none"]);
  assert.deepEqual(await done(`work/${id}`, "PATCH", { team: "SAM", status: "active" }), { ok: true, number: "SAM-2" });
  assert.deepEqual([place(id), row(id).proof], [["active", "Active"], null]);
});

test("a call that an agent is refused for its status or its repo doesn't move the ticket either", async () => {
  const { done, ticket, all, asAgent, stored } = await setup();
  const old = (await done("repos", "POST", { name: "Old" })).id;
  const next = (await done("teams/DES")).columns.find((column: any) => column.status === "next").id;
  const built = (await done("teams/DES/columns", "POST", { name: "In review", status: "built" })).id;
  all("UPDATE projects SET require_proof = 1");
  const { id } = await ticket();
  const before = stored();
  const NO_PROOF = /^Error: Nothing was saved: this repo requires proof/;
  const NOT_THE_REPO = /^Error: Nothing was saved: only a person can change or remove a ticket's repo/;
  const refusals: Array<[Parameters<typeof asAgent>[1], RegExp]> = [
    [{ team: "DES", status: "built", title: "Find" }, NO_PROOF],
    [{ team: "DES", columnId: built, title: "Find" }, NO_PROOF],
    [{ team: "DES", repoId: old, title: "Find" }, NOT_THE_REPO],
    [{ team: "DES", repoId: null, columnId: next }, NOT_THE_REPO],
    [{ team: "DES", repoId: old, status: "active" }, NOT_THE_REPO],
  ];
  for (const [change, why] of refusals) {
    await assert.rejects(asAgent(id, change), why, JSON.stringify(change));
    assert.deepEqual(stored(), before, JSON.stringify(change));
  }
});

test("a move with a status gives one new number and the new team's column, by the new team's triage", async () => {
  const { done, ticket, asAgent, place, history, all, design } = await setup();
  await done("teams/DES", "PATCH", { triage: false });
  const { id } = await ticket();
  assert.equal((await asAgent(id, { team: "DES", status: "active" })).number, "DES-1");
  assert.deepEqual([place(id), history(id).slice(1)], [["active", "Active"], ["Codex: Moved from SAM-1 to Design as DES-1", "Codex: Moved to active"]]);
  assert.equal((await done("work/SAM-1")).item.number, "DES-1");
  assert.deepEqual(all("SELECT last_number FROM teams ORDER BY position"), [{ last_number: 1 }, { last_number: 1 }]);

  // Triage is on in the team it goes to, off in the one it leaves, and then the other way round.
  assert.deepEqual([(await asAgent(id, { team: "SAM", status: "inbox" })).number, place(id)], ["SAM-2", ["inbox", "Triage"]]);
  const back = await asAgent(id, { team: "DES", status: "inbox" });
  assert.deepEqual([back.number, back.status, place(id)], ["DES-2", "backlog", ["backlog", "Backlog"]]);
  assert.equal(history(id).at(-1), "Codex: Moved to backlog");

  // Its own team is no move.
  assert.equal((await asAgent(id, { team: design.id, status: "next" })).number, "DES-2");
  assert.equal(all("SELECT * FROM former_numbers").length, 3);
});

test("a move with a status goes by the new team as it is when it is written", async () => {
  const { all, ticket, asAgent, place, rightBefore, design, stored } = await setup();
  const { id } = await ticket();
  const off = rightBefore(/former_numbers/, () => all("UPDATE teams SET triage = 0 WHERE id = ?", design.id));
  const { number, status } = await asAgent(id, { team: "DES", status: "inbox" });
  off();
  assert.deepEqual([number, status, place(id)], ["DES-1", "backlog", ["backlog", "Backlog"]]);

  const other = await ticket("Second");
  let before: unknown;
  const gone = rightBefore(/former_numbers/, () => {
    all("UPDATE teams SET position = 1000000000 WHERE id = ?", design.id);
    before = stored();
  });
  await assert.rejects(asAgent(other.id, { team: "DES", status: "active" }), /^Error: Team not found$/);
  gone();
  assert.deepEqual(stored(), before);
});

test("a call with a team, a repo and a column is saved whole when the ticket changes at that moment, or not at all", async () => {
  const { done, refused, ticket, all, rightBefore, row, place, history, asAgent, stored, design, first, app } = await setup();
  const old = (await done("repos", "POST", { name: "Old" })).id;
  const soon = (await done("teams/DES/columns", "POST", { name: "Soon", status: "next" })).id;
  const { id } = await ticket("Search", { status: "backlog" });
  const next = rightBefore(/former_numbers/, () => all("UPDATE work_items SET status = 'next', column_id = ? WHERE id = ?", `col_${first}_next`, id));
  assert.deepEqual(await done(`work/${id}`, "PATCH", { team: "DES", repoId: old, title: "Find" }), { ok: true, number: "DES-1" });
  next();
  assert.deepEqual([place(id), row(id).project_id, row(id).title], [["next", "Next"], old, "Find"]);
  assert.deepEqual(history(id).slice(1), ["Sam: Moved from SAM-1 to Design as DES-1", "Sam: Repo changed to Old"]);

  // A person gives it a repo just before, so the agent can't, and the ticket stays where it is.
  const other = await ticket("Second", { repoId: null, team: "SAM" });
  let before: unknown;
  const given = rightBefore(/former_numbers/, () => {
    all("UPDATE work_items SET project_id = ? WHERE id = ?", old, other.id);
    before = stored();
  });
  await assert.rejects(asAgent(other.id, { team: "DES", repoId: app }), /only a person can change/);
  given();
  assert.deepEqual(stored(), before);

  // It changes before every try.
  for (const change of [{ columnId: soon }, { status: "active" }]) {
    let at = 0;
    const again = () => {
      all("UPDATE work_items SET repo_changed_at = ? WHERE id = ?", ++at, other.id);
      if (at < 5) rightBefore(/former_numbers/, again);
    };
    rightBefore(/former_numbers/, again);
    const [status, error] = await refused(`work/${other.id}`, "PATCH", { team: "DES", repoId: null, title: "Find", ...change });
    assert.deepEqual([status, error.slice(0, 18), at], [409, "Nothing was saved:", 5]);
    assert.deepEqual([row(other.id).title, row(other.id).number, row(other.id).project_id, place(other.id)], ["Second", 2, old, ["next", "Next"]]);
    assert.deepEqual([history(other.id).length, all("SELECT last_number FROM teams WHERE id = ?", design.id)], [1, [{ last_number: 1 }]]);
  }
});

test("a title or a body is saved also when the ticket keeps changing", async () => {
  const { done, ticket, all, rightBefore, row, place } = await setup();
  const { id } = await ticket("Search");
  let at = 0;
  const again = () => {
    all("UPDATE work_items SET repo_changed_at = ?, status = 'active', column_id = replace(column_id, '_next', '_active') WHERE id = ?", ++at, id);
    rightBefore(/^update "work_items"/i, again);
  };
  rightBefore(/^update "work_items"/i, again);
  assert.deepEqual(await done(`work/${id}`, "PATCH", { title: "Find", body: "By name" }), { ok: true });
  assert.deepEqual([at, row(id).title, row(id).body, place(id)], [1, "Find", "By name", ["active", "Active"]]);
});

test("a column chosen while the ticket goes to another team isn't used there", async () => {
  const { done, ticket, all, rightBefore, place, design } = await setup();
  const { id: soon } = await done("teams/SAM/columns", "POST", { name: "Soon", status: "next" });
  const { id } = await ticket();
  const moved = rightBefore(/^update "work_items"/i, () => all("UPDATE work_items SET team_id = ?, number = 1, column_id = ? WHERE id = ?", design.id, `col_${design.id}_next`, id));
  await done(`work/${id}`, "PATCH", { columnId: soon });
  moved();
  assert.deepEqual(place(id), ["next", "Next"]);
});

test("a title or a body that isn't text is refused before anything is written", async () => {
  const { refused, ticket, stored } = await setup();
  const { id } = await ticket();
  const before = stored();
  for (const field of ["title", "body"]) {
    assert.deepEqual(await refused(`work/${id}`, "PATCH", { team: "DES", [field]: 5 }), [400, `Invalid ${field}: it has to be text`]);
  }
  assert.deepEqual(stored(), before);
});

test("tickets created in and moved into a team at the same moment get different numbers", async () => {
  const { done, ticket, move, all, place } = await setup();
  const ids: string[] = [];
  for (let n = 0; n < 8; n++) ids.push((await ticket(`T${n}`)).id);
  const made = await Promise.all(ids.flatMap((id, n) => [move(id, "DES"), ticket(`New ${n}`, { team: "DES" }).then(({ number }) => number)]));
  assert.deepEqual(made.map((number) => Number(number.replace("DES-", ""))).sort((a, b) => a - b), Array.from({ length: 16 }, (_, n) => n + 1));
  for (const { id } of all("SELECT id FROM work_items")) place(id);
  for (const [n, id] of ids.entries()) assert.equal((await done(`work/SAM-${n + 1}`)).item.id, id);
});

test("deleting a team moves its tickets and repos, and a claim on one survives", async () => {
  const { done, ticket, ok, place, history, row, all, app, design, first, db, workspace } = await setup();
  const site = await done("repos", "POST", { name: "Site" });
  all("UPDATE projects SET team_id = ? WHERE id = ?", design.id, site.id);
  await ticket("Ours");
  await done("teams/DES/columns", "POST", { name: "Soon", status: "next" });
  const [active, released, found] = [(await ticket("Claimed")).id, (await ticket("Old", { status: "released" })).id, (await ticket("Found", { status: "inbox" })).id];
  for (const id of [active, released, found]) await done(`work/${id}`, "PATCH", { team: "DES" });
  await ok("claim_work", { id: active });
  await done("teams/SAM", "PATCH", { triage: false });
  const stored = row(released);

  assert.deepEqual(await done("teams/DES", "DELETE", { moveTo: "SAM" }), { ok: true });
  assert.deepEqual([active, released, found].map((id) => (row(id).number)), [5, 6, 7]);
  assert.deepEqual([place(active), place(released), place(found)], [["active", "Active"], ["released", "Released"], ["backlog", "Backlog"]]);
  // The list of finished tickets keeps its order, and the verdict stays.
  assert.deepEqual([row(released).updated_at, row(released).proof], [stored.updated_at, stored.proof]);
  assert.equal(history(released).at(-1), "Sam: Moved from DES-2 to Sam's workspace as SAM-6");
  assert.deepEqual(history(found).slice(-2), ["Sam: Moved from DES-3 to Sam's workspace as SAM-7", "Sam: Moved to backlog"]);
  for (const number of ["SAM-2", "DES-1", "SAM-5"]) assert.equal((await done(`work/${number}`)).item.id, active, number);
  assert.equal((await ticket("Next")).number, "SAM-8");
  assert.deepEqual(all("SELECT id, team_id FROM projects ORDER BY rowid"), [{ id: app, team_id: first }, { id: site.id, team_id: first }]);

  // The team is nowhere any more, and its key is still taken.
  assert.deepEqual((await done("me")).teams.map((team: any) => team.key), ["SAM"]);
  assert.deepEqual((await teamsOf(db, workspace)).map((team) => team.key), ["SAM"]);
  assert.equal((await createTeam(db, workspace, { name: "Design" }, [])).key, "DES2");

  assert.equal((await ok("leave_handoff", { id: active, summary: "x", nextAction: "y" })).status, "active");
  assert.equal((await ok("mark_built", { id: "DES-1" })).status, "built");
  assert.deepEqual(place(active), ["built", "Built"]);
});

test("nothing reaches a deleted team, and only its numbers lead anywhere", async () => {
  const { done, refused, design, all, ticket, first } = await setup();
  const { id: column } = await done("teams/DES/columns", "POST", { name: "Soon", status: "next" });
  const { id } = await ticket();
  await done(`work/${id}`, "PATCH", { team: "DES" });
  await done("teams/DES", "DELETE", { moveTo: first });
  for (const team of ["DES", design.id]) {
    const asks: Array<[string, string, unknown?]> = [
      [`teams/${team}`, "GET"], [`teams/${team}`, "PATCH", { key: "DES", position: 0 }], [`teams/${team}`, "DELETE", { moveTo: "SAM" }],
      [`teams/${team}/members/me`, "POST"], [`teams/${team}/columns`, "POST", { name: "X", status: "next" }], [`work/${id}`, "PATCH", { team }],
    ];
    for (const [path, method, body] of asks) assert.deepEqual(await refused(path, method, body), [404, "Team not found"], `${method} ${path}`);
  }
  assert.deepEqual(await refused(`columns/${column}`, "PATCH", { name: "Later" }), [404, "Column not found"]);
  assert.deepEqual(await refused("teams/SAM", "PATCH", { key: "DES" }), [400, "Invalid key: DES is or was another team's key"]);
  // A Worker from the release before this goes by the key, and gives new tickets to the team that is first.
  assert.deepEqual(all("SELECT position, current FROM teams JOIN team_keys ON team_id = id WHERE id = ?", design.id), [{ position: 1_000_000_000, current: 0 }]);
  assert.equal((await done("work/DES-1")).item.number, "SAM-2");
});

test("the first team can be deleted: new people, new tickets, old Workers' tickets and repos without a team go to the next", async () => {
  const { done, relay, all, workspace, design, first, app, ticket, row, place } = await setup();
  await done("teams", "POST", { name: "Ops" });
  const { id } = await ticket();
  assert.equal(all("SELECT team_id FROM projects")[0].team_id, null);
  // To another team than the next one.
  await done("teams/SAM", "DELETE", { moveTo: "OPS" });
  assert.equal((await done(`work/${id}`)).item.number, "OPS-1");
  assert.equal(all("SELECT team_id FROM projects WHERE id = ?", app)[0].team_id, row(id).team_id);
  all("UPDATE projects SET team_id = NULL");
  assert.equal((await ticket("Next")).number, "DES-1");
  // As a Worker from before teams adds one. The next start gives it a place.
  all("INSERT INTO work_items (id, workspace_id, project_id, type, title, created_at, updated_at) VALUES ('wrk_old', ?, ?, 'task', 'Old', 1, 1)", workspace, app);
  await ensureSchema(relay.env.DB as any);
  assert.deepEqual([row("wrk_old").team_id, row("wrk_old").number, place("wrk_old")], [design.id, 2, ["inbox", "Triage"]]);

  all("INSERT INTO invites (id, workspace_id, email, token, created_at) VALUES ('inv_1', ?, 'ana@example.com', 'abc', 1)", workspace);
  await relay.devSignIn("ana@example.com", "Ana");
  await done("invites/abc/accept", "POST");
  const [ana] = all("SELECT id FROM users WHERE email = 'ana@example.com'");
  assert.deepEqual(all("SELECT team_id FROM team_members WHERE user_id = ? AND workspace_id = ?", ana.id, workspace), [{ team_id: design.id }]);
  assert.equal(all("SELECT * FROM team_members WHERE team_id = ?", first).length, 0);
});

test("only an owner deletes a team, never the last one", async () => {
  const { done, refused, relay, workspace, all } = await setup();
  assert.deepEqual(await refused("teams/DES", "DELETE", {}), [400, "Invalid moveTo: say which team its tickets go to"]);
  assert.deepEqual(await refused("teams/DES", "DELETE"), [400, "Invalid moveTo: say which team its tickets go to"]);
  assert.deepEqual(await refused("teams/DES", "DELETE", { moveTo: "DES" }), [400, "Invalid moveTo: choose another team than the one to delete"]);
  assert.deepEqual(await refused("teams/DES", "DELETE", { moveTo: "NONE" }), [404, "Team not found"]);
  await relay.devSignIn("ana@example.com", "Ana");
  await relay.joinWorkspace(workspace);
  assert.deepEqual(await refused("teams/DES", "DELETE", { moveTo: "SAM" }), [403, "Only owners can delete a team"]);
  await relay.devSignIn("sam@example.com", "Sam");
  await done("teams/DES", "DELETE", { moveTo: "SAM" });
  for (const moveTo of ["SAM", "DES", undefined]) {
    assert.deepEqual(await refused("teams/SAM", "DELETE", { moveTo }), [400, "Invalid team: a workspace keeps at least one team"]);
  }
  assert.equal(all("SELECT id FROM teams WHERE workspace_id = ? AND position < 1000", workspace).length, 1);
});

test("two owners who delete each other's team at once leave one, with every ticket in it", async () => {
  const { db, workspace, first, design, ticket, done, all, place } = await setup();
  const ids = [(await ticket("One")).id, (await ticket("Two")).id];
  await done(`work/${ids[1]}`, "PATCH", { team: "DES" });
  const both = await Promise.allSettled([deleteTeam(db, workspace, first, design.id, SAM), deleteTeam(db, workspace, design.id, first, SAM)]);
  assert.deepEqual(both.map((one) => one.status).sort(), ["fulfilled", "rejected"]);
  const left = await teamsOf(db, workspace);
  assert.equal(left.length, 1);
  assert.deepEqual(all("SELECT DISTINCT team_id FROM work_items"), [{ team_id: left[0].id }]);
  for (const id of ids) assert.deepEqual(place(id), ["next", "Next"]);
});

test("a ticket created or moved into a team at the moment it is deleted goes to one that is there", async () => {
  const { all, ticket, done, place, rightBefore, first, design, ok } = await setup();
  const gone = () => all("UPDATE teams SET position = 1000000000 WHERE id = ?", first) && all("UPDATE team_keys SET current = 0 WHERE team_id = ?", first);
  const created = rightBefore(/^insert into "work_items"/i, gone);
  const made = await ok("create_work", { project: "app", type: "task", title: "Found" });
  created();
  assert.equal(made.number, "DES-1");
  assert.deepEqual(place(made.id), ["inbox", "Triage"]);
  assert.equal(all("SELECT last_number FROM teams WHERE id = ?", first)[0].last_number, 0);
  assert.equal((await ticket("Next")).number, "DES-2");
  assert.equal((await done("teams")).length, 1);
  assert.equal(design.key, "DES");
});

test("a team with hundreds of tickets is deleted in one go, and they keep their order", async () => {
  const { relay, all, db, workspace, app, design, first, ticket, done } = await setup();
  await ticket("Ours");
  const add = relay.sqlite.prepare("INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at, team_id, number, column_id) VALUES (?, ?, ?, 'task', 'T', 'next', ?, 1, ?, ?, ?)");
  // Created in another order than numbered, as tickets that came from other teams are.
  for (let n = 1; n <= 300; n++) add.run(`wrk_${n}`, workspace, app, 1000 - n, design.id, n, `col_${design.id}_next`);
  all("UPDATE teams SET last_number = 300 WHERE id = ?", design.id);
  const from = relay.sql().length;
  const trips = relay.trips();
  await deleteTeam(db, workspace, design.id, first, SAM);
  assert.ok(relay.sql().length - from < 20, `${relay.sql().length - from} statements`);
  assert.ok(relay.trips() - trips <= 3);
  const moved = all("SELECT id, number FROM work_items WHERE created_at < 2000 ORDER BY number");
  assert.deepEqual(moved, Array.from({ length: 300 }, (_, n) => ({ id: `wrk_${n + 1}`, number: n + 2 })));
  assert.equal((await done("work/DES-300")).item.id, "wrk_300");
  assert.equal((await ticket("Next")).number, "SAM-302");
});
