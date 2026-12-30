// What a board page gets: its columns, the light cards, and its closed tickets 50 at a time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { samsTeams, scans } from "./support/teams.mts";

// Every look at the clock is a millisecond later, so that tickets made in a row never get the same moment.
let clock = Date.now();
Date.now = () => ++clock;

const VERIFIED = JSON.stringify({ verdict: "verified", reason: "Checks passed on the current code.", rerun: null, checks: [] });
const UNVERIFIED = JSON.stringify({ verdict: "unverified", reason: "No test ran.", rerun: null, checks: [] });
const STATUSES = ["inbox", "backlog", "next", "active", "blocked", "built", "released", "dropped"];

async function setup() {
  const sams = await samsTeams();
  const { all, done, workspace, first, app } = sams;
  let made = 1000;
  /** Many tickets at once, straight into the database. Each is a millisecond older than the one before it. */
  const insert = (many: number, over: Record<string, unknown> = {}) => {
    for (let n = 0; n < many; n++) {
      const number = ++made;
      const status = (over.status as string) ?? "released";
      const item: Record<string, unknown> = {
        id: `wrk_${number}`, workspace_id: workspace, project_id: app, type: "task", title: `Old ${n}`, body: "Long text", status, priority: "medium",
        created_at: 1_000_000 - number, updated_at: 1_000_000 - number, team_id: first, number, column_id: `col_${first}_${status}`, place: -number, ...over,
      };
      all(`INSERT INTO work_items (${Object.keys(item)}) VALUES (${Object.keys(item).map(() => "?")})`, ...Object.values(item));
    }
  };
  const session = (id: string, workId: string, over: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { id, workspace_id: workspace, work_item_id: workId, actor_type: "agent", actor_name: "Codex", status: "active", started_at: 5000, ...over };
    all(`INSERT INTO sessions (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`, ...Object.values(row));
  };
  const set = (id: string, values: Record<string, unknown>) =>
    all(`UPDATE work_items SET ${Object.keys(values).map((name) => `${name} = ?`)} WHERE id = ?`, ...Object.values(values), id);
  const addColumn = (id: string, name: string, status: string, over: { position?: number; hidden?: number; team?: string } = {}) =>
    all("INSERT INTO board_columns (id, workspace_id, team_id, name, status, position, hidden) VALUES (?, ?, ?, ?, ?, ?, ?)", id, workspace, over.team ?? first, name, status, over.position ?? 99, over.hidden ?? 0);
  const board = (page = "team=SAM") => done(`board?${page}`);
  const closed = (query: string, page = "team=SAM") => done(`board/closed?${page}&${query}`);
  const card = async (id: string, page?: string) => (await board(page)).cards.find((one: any) => one.id === id);
  const column = (status: string, team = first) => `col_${team}_${status}`;
  /** The titles that a filter leaves of the released tickets, and their number. */
  const released = async (filter: string) => {
    const { cards, total } = await closed(`column=${column("released")}&${filter}`);
    return [cards.map((one: any) => one.title).sort(), total];
  };
  return { ...sams, insert, session, set, addColumn, board, closed, card, column, released };
}

test("a card has what it shows and nothing else", async () => {
  const { ok, ticket, card, row, app, column, all, workspace, done } = await setup();
  const [{ user_id: sam }] = all("SELECT user_id FROM members WHERE workspace_id = ?", workspace);
  const { id } = await ticket("Search", { body: "Long text", priority: "high", assigneeId: sam });
  await ok("claim_work", { id, agent: "Codex" });
  await ok("leave_handoff", { id, summary: "Half done", nextAction: "Finish it" });
  await done(`work/${id}/comments`, "POST", { body: "Looks good" });
  await done("work/change", "POST", { ids: [id], columnId: column("next") });
  const { created_at: createdAt, updated_at: updatedAt, place } = row(id);
  const expected = {
    id, number: "SAM-1", type: "task", title: "Search", priority: "high", status: "next", columnId: column("next"), place,
    assigneeId: sam, repoId: app, createdAt, updatedAt, state: null,
  };
  assert.deepEqual(await card(id), expected);
  assert.deepEqual(await card(id, "repo=app"), expected);
});

test("the state line: blocked before agent before proof", async () => {
  const { ticket, session, set, card, all } = await setup();
  const { id } = await ticket("Search", { status: "built" });
  set(id, { proof: VERIFIED, merged_at: 1, merged_pr: 34 });
  session("ses_old", id, { status: "ended", started_at: 9000 });
  assert.deepEqual((await card(id)).state, { kind: "proof", verdict: "verified", pr: 34 }, "a claim that has ended says nothing");
  session("ses_now", id, { actor_name: "claude-code" });
  assert.deepEqual((await card(id)).state, { kind: "agent", agent: "Claude Code", since: 5000 });
  set(id, { status: "blocked", blocked_reason: "Needs a key", proof: null });
  assert.deepEqual((await card(id)).state, { kind: "blocked", reason: "Needs a key", claimed: true });
  all("UPDATE sessions SET status = 'ended'");
  assert.deepEqual((await card(id)).state, { kind: "blocked", reason: "Needs a key" });
  set(id, { status: "active", blocked_reason: null });
  assert.equal((await card(id)).state, null);
});

test("a claim without a plugin has no activity, and it is gone after the handoff", async () => {
  const { ok, ticket, card, all } = await setup();
  const { id } = await ticket();
  await ok("claim_work", { id, agent: "Codex" });
  const [{ started_at: since }] = all("SELECT started_at FROM sessions");
  assert.deepEqual((await card(id)).state, { kind: "agent", agent: "Codex", since });
  await ok("leave_handoff", { id, summary: "Done for today" });
  assert.equal((await card(id)).state, null);
});

test("a person who claims a ticket isn't an agent", async () => {
  const { ticket, card, done } = await setup();
  const { id } = await ticket();
  await done(`work/${id}/claim`, "POST", { machine: "web app" });
  assert.equal((await card(id)).state, null);
  await done(`work/${id}`, "PATCH", { status: "blocked" });
  assert.deepEqual((await card(id)).state, { kind: "blocked", reason: null });
});

test("a ticket that an agent claims and then blocks shows the reason, and still counts as an agent's", async () => {
  const { ok, ticket, card, all } = await setup();
  const { id } = await ticket();
  await ok("claim_work", { id, agent: "Codex" });
  await ok("block_work", { id, reason: "Which plan is it for?" });
  assert.equal(all("SELECT status FROM sessions")[0].status, "active");
  assert.deepEqual((await card(id)).state, { kind: "blocked", reason: "Which plan is it for?", claimed: true });
});

test("a closed ticket shows no claim, though one is still open", async () => {
  const { ok, ticket, card, closed, column, done, released, all } = await setup();
  const { id } = await ticket();
  await ok("claim_work", { id, agent: "Codex" });
  await done(`work/${id}`, "PATCH", { status: "built" });
  assert.equal((await card(id)).state.kind, "agent", "built isn't closed");
  await done(`work/${id}`, "PATCH", { status: "released" });
  assert.equal(all("SELECT status FROM sessions")[0].status, "active");
  const verdict = { kind: "proof", verdict: "none", pr: null };
  assert.deepEqual((await card(id)).state, verdict);
  assert.deepEqual((await closed(`column=${column("released")}`)).cards[0].state, verdict);
  assert.deepEqual(await released("agent=true"), [[], 0], "nor is an agent on it for the filter");
  await done(`work/${id}`, "PATCH", { status: "dropped" });
  assert.equal((await card(id)).state, null);
});

test("a blocked card has block_work's reason, and a person's block has none", async () => {
  const { ok, ticket, card, done } = await setup();
  const [asked, byHand] = [await ticket("Asked"), await ticket("By hand")];
  await ok("block_work", { id: asked.id, reason: "Which plan is it for?" });
  await done(`work/${byHand.id}`, "PATCH", { status: "blocked" });
  assert.deepEqual((await card(asked.id)).state, { kind: "blocked", reason: "Which plan is it for?" });
  assert.deepEqual((await card(byHand.id)).state, { kind: "blocked", reason: null });
});

test("built and released cards have their verdict and merge, and a dropped one has neither", async () => {
  const { ticket, set, card } = await setup();
  const { id } = await ticket("Search", { status: "built" });
  const cases: [Record<string, unknown>, unknown][] = [
    [{ proof: null }, { kind: "proof", verdict: "none", pr: null }],
    [{ proof: "{" }, { kind: "proof", verdict: "none", pr: null }],
    [{ proof: UNVERIFIED }, { kind: "proof", verdict: "unverified", pr: null }],
    [{ proof: UNVERIFIED, merged_at: 5, merged_pr: 7 }, { kind: "proof", verdict: "unverified", pr: 7 }],
    [{ status: "released", proof: VERIFIED }, { kind: "proof", verdict: "verified", pr: 7 }],
    [{ status: "dropped", proof: null }, null],
  ];
  for (const [values, state] of cases) {
    set(id, values);
    assert.deepEqual((await card(id)).state, state, JSON.stringify(values));
  }
});

test("a team's board has its columns, and each card names one of them", async () => {
  const { insert, ticket, set, addColumn, board, column, first, done } = await setup();
  addColumn("col_review", "In review", "built", { hidden: 1 });
  const { id } = await ticket("Stale");
  set(id, { status: "built" }); // as a Worker from before columns writes it
  const second = await ticket("Second", { columnId: "col_review", status: undefined });
  insert(1, { column_id: null });
  insert(1, { column_id: "col_gone", status: "dropped" });
  const { columns, shared, cards } = await board();
  assert.equal(shared, true);
  assert.deepEqual(columns.map((one: any) => [one.id, one.name, one.status, one.hidden]), [
    ...["inbox", "backlog", "next", "active", "blocked", "built"].map((status) => [column(status), status === "inbox" ? "Triage" : status[0].toUpperCase() + status.slice(1), status, false]),
    ["col_review", "In review", "built", true],
    [column("released"), "Released", "released", false],
    [column("dropped"), "Dropped", "dropped", false],
  ]);
  const shown = Object.fromEntries(cards.map((one: any) => [one.title + one.status, one.columnId]));
  assert.deepEqual(shown, { Stalebuilt: column("built"), Secondbuilt: "col_review", "Old 0released": column("released"), "Old 0dropped": column("dropped") });
  assert.equal(second.columnId, "col_review");

  // Triage that the team turned off is still there for what an old Worker put in it.
  await done("teams/SAM", "PATCH", { triage: false });
  const [triage, backlog] = (await board()).columns;
  assert.deepEqual([triage.id, triage.hidden, triage.off, backlog.off], [`col_${first}_inbox`, true, true, undefined]);
});

test("a repo's board in a workspace with one team has that team's columns, also for a ticket without a team", async () => {
  const { ticket, set, board, column, first } = await setup();
  const [a, b] = [await ticket("A"), await ticket("B")];
  set(b.id, { team_id: null, number: null, column_id: null, place: null, created_at: 77 });
  const { columns, shared, cards } = await board("repo=app");
  assert.deepEqual([shared, columns.map((one: any) => one.id)], [true, STATUSES.map((status) => `col_${first}_${status}`)]);
  assert.deepEqual(cards.map((one: any) => [one.id, one.number, one.columnId]), [[a.id, "SAM-1", column("next")], [b.id, null, column("next")]]);
  assert.equal(cards[1].place, -77);
});

test("a repo's board in a workspace with two teams has the eight statuses and no shared order", async () => {
  const { ticket, insert, done, board, closed, refused, column } = await setup();
  await done("teams", "POST", { name: "Design" });
  const [a, b] = [await ticket("A"), await ticket("B", { team: "DES", status: "active" })];
  await ticket("Elsewhere", { team: "DES", repoId: null });
  insert(51);
  const { columns, shared, cards } = await board("repo=app");
  assert.equal(shared, false);
  assert.deepEqual(columns.map((one: any) => [one.id, one.status, one.hidden]), STATUSES.map((status) => [status, status, false]));
  const open = cards.filter((one: any) => one.status !== "released");
  assert.deepEqual(open.map((one: any) => [one.id, one.number, one.columnId]).sort(), [[a.id, "SAM-1", "next"], [b.id, "DES-1", "active"]].sort());
  assert.equal(cards.length, 52);
  const rest = await closed("status=released&skip=50", "repo=app");
  assert.deepEqual([rest.cards.map((one: any) => [one.title, one.columnId]), rest.total], [[["Old 50", "released"]], 51]);
  assert.match((await refused(`board/closed?repo=app&column=${column("released")}`, "GET"))[1], /^Invalid status/);
  // Each team's own page keeps its order.
  assert.equal((await board("team=DES")).shared, true);
});

test("a board says which workspace's it is, and which team's or repo's", async () => {
  const { all, board } = await setup();
  const [{ id: repoId, workspace_id: workspaceId }] = all("SELECT id, workspace_id FROM projects WHERE slug = 'app'");
  const [{ id: teamId }] = all("SELECT id FROM teams");
  const whose = ({ workspaceId, teamId, repoId }: any) => ({ workspaceId, teamId, repoId });
  assert.deepEqual(whose(await board("team=SAM")), { workspaceId, teamId, repoId: undefined });
  assert.deepEqual(whose(await board("repo=app")), { workspaceId, teamId: undefined, repoId });
});

test("open cards come in the order of their places, and closed ones latest first", async () => {
  const { insert, ticket, done, board, column } = await setup();
  const made = [];
  for (const title of ["A", "B", "C"]) made.push((await ticket(title)).id);
  await done("work/change", "POST", { ids: [made[0]], columnId: column("next"), at: { after: made[2] } });
  insert(3);
  assert.deepEqual((await board()).cards.map((one: any) => one.title), ["C", "A", "B", "Old 0", "Old 1", "Old 2"]);
});

test("closed tickets come 50 at a time with the true total", async () => {
  const { insert, set, closed, column, board, row } = await setup();
  insert(120);
  insert(3, { status: "dropped" });
  set("wrk_1120", { proof: VERIFIED, merged_pr: 9, merged_at: 1 });
  const pages = [];
  for (const skip of [0, 50, 100, 150]) pages.push(await closed(`column=${column("released")}&skip=${skip}`));
  assert.deepEqual(pages.map(({ cards, total }) => [cards.length, total]), [[50, 120], [50, 120], [20, 120], [0, 120]]);
  assert.deepEqual(pages.flatMap(({ cards }) => cards.map((one: any) => one.title)), Array.from({ length: 120 }, (_, n) => `Old ${n}`));
  const last = pages[2].cards;
  assert.deepEqual(last.at(-1), {
    id: "wrk_1120", number: "SAM-1120", type: "task", title: "Old 119", priority: "medium", status: "released", columnId: column("released"), place: -1120,
    assigneeId: null, repoId: row("wrk_1120").project_id, createdAt: 998880, updatedAt: 998880, state: { kind: "proof", verdict: "verified", pr: 9 },
  });
  const { cards } = await board();
  assert.deepEqual([cards.length, cards.slice(0, 50)], [53, pages[0].cards], "the board has the first page of each");
});

test("tickets that were updated at the same moment are neither repeated nor skipped between pages", async () => {
  const { insert, closed, column } = await setup();
  insert(120, { updated_at: 500 });
  const ids = [];
  for (const skip of [0, 50, 100]) ids.push(...(await closed(`column=${column("released")}&skip=${skip}`)).cards.map((one: any) => one.id));
  assert.deepEqual(ids, Array.from({ length: 120 }, (_, n) => `wrk_${1001 + n}`));
});

test("a team with two Released columns pages each of them", async () => {
  const { insert, addColumn, closed, column, board } = await setup();
  addColumn("col_live", "Live", "released");
  insert(60, { column_id: "col_live" });
  insert(60);
  insert(1, { column_id: null, title: "No column" });
  insert(1, { column_id: "col_gone", title: "Column gone" });
  const live = await closed("column=col_live&skip=50");
  assert.deepEqual([live.cards.length, live.total, live.cards[0].columnId], [10, 60, "col_live"]);
  const main = await closed(`column=${column("released")}&skip=50`);
  assert.deepEqual([main.cards.length, main.total], [12, 62]);
  assert.deepEqual(main.cards.slice(-2).map((one: any) => [one.title, one.columnId]), [["No column", column("released")], ["Column gone", column("released")]]);
  // The board has the newest 50 of the status, whatever their column.
  assert.deepEqual([...new Set((await board()).cards.map((one: any) => one.columnId))], ["col_live"]);
});

test("a released ticket older than the newest 50 is found by find and by a filter", async () => {
  const { insert, set, board, released } = await setup();
  insert(80);
  set("wrk_1080", { title: "Export as CSV", type: "issue" });
  assert.ok(!(await board()).cards.some((one: any) => one.id === "wrk_1080"));
  for (const filter of ["find=csv", "find=CSV+export", "type=issue", "find=sam-1080"]) assert.deepEqual(await released(filter), [["Export as CSV"], 1], filter);
  assert.deepEqual(await released("find=csv+import"), [[], 0]);
});

test("find takes %, _ and ' as plain characters, and eng-42", async () => {
  const { insert, set, released, done, ok, all } = await setup();
  const titles = ["100% done", "100 done", "snake_case", "snakeXcase", "Sam's page", "C:\\temp", "Search 42", "See ENG-1009 first", "The ninth"];
  insert(titles.length);
  titles.forEach((title, n) => set(`wrk_${1001 + n}`, { title }));
  await done("teams/SAM", "PATCH", { key: "ENG" });
  const found = async (find: string) => (await released(`find=${encodeURIComponent(find)}`))[0];
  assert.deepEqual(await found("100%"), ["100% done"]);
  assert.deepEqual(await found("e_c"), ["snake_case"]);
  assert.deepEqual(await found("sam's"), ["Sam's page"]);
  assert.deepEqual(await found("c:\\t"), ["C:\\temp"]);
  assert.deepEqual(await found('"'), []);
  assert.deepEqual(await found("42"), ["Search 42"]);
  assert.deepEqual(await found("1009"), ["See ENG-1009 first", "The ninth"]);
  assert.deepEqual(await found("100"), ["100 done", "100% done", "See ENG-1009 first"], "the whole number, or a part of the title");
  assert.deepEqual(await found("1009 ninth"), [], "with other words it is a word");
  assert.deepEqual(await found(" eng-1009 "), ["See ENG-1009 first", "The ninth"]);
  assert.deepEqual(await found("SAM-1009"), ["The ninth"], "a key that the team had before");
  assert.deepEqual(await found("ENG-7"), []);
  assert.deepEqual((await found("  ")).length, titles.length);

  // A number that the ticket had in another team.
  await done("teams", "POST", { name: "Design" });
  const moved = await done("work", "POST", { type: "task", title: "Moved", status: "released", team: "DES" });
  await ok("update_work", { id: moved.id, team: "ENG" });
  assert.equal(all("SELECT count(*) AS many FROM former_numbers")[0].many, 1);
  assert.deepEqual(await found("des-1"), ["Moved"]);
});

test("find with only digits finds every team's ticket with that number", async () => {
  const { insert, set, done, closed } = await setup();
  const design = await done("teams", "POST", { name: "Design" });
  insert(1, { title: "Ours" });
  insert(1, { title: "Theirs", team_id: design.id, column_id: null });
  insert(1, { title: "Another" });
  set("wrk_1002", { number: 1001 });
  for (const [find, titles] of [["1001", ["Ours", "Theirs"]], [" 1003 ", ["Another"]], ["0", []], ["99999999999999999999", []]] as const) {
    const { cards, total } = await closed(`status=released&find=${encodeURIComponent(find)}`, "repo=app");
    assert.deepEqual([cards.map((one: any) => one.title), total], [titles, titles.length], find);
  }
});

test("find takes any letter case in other alphabets too, and words of any length", async () => {
  const { insert, set, released } = await setup();
  const long = "réinitialisation-automatique-des-mots-de-passe-expirés";
  const titles = ["Événement manqué", "ÉVÉNEMENT PRÉVU", "Не работает вход", "تصدير التذاكر", long];
  insert(titles.length);
  titles.forEach((title, n) => set(`wrk_${1001 + n}`, { title }));
  const found = async (find: string) => (await released(`find=${encodeURIComponent(find)}`))[0];
  assert.deepEqual(await found("événement"), ["ÉVÉNEMENT PRÉVU", "Événement manqué"].sort());
  assert.deepEqual(await found("ÉVÉNEMENT manqué"), ["Événement manqué"]);
  assert.deepEqual(await found("не ВХОД"), ["Не работает вход"]);
  assert.deepEqual(await found("التذاكر"), ["تصدير التذاكر"]);
  assert.deepEqual(await found(long), [long]);
});

test("several choices in one filter mean any of them, and different filters must all match", async () => {
  const { insert, set, released, closed, column, done, app, all, workspace } = await setup();
  const [{ user_id: sam }] = all("SELECT user_id FROM members WHERE workspace_id = ?", workspace);
  const site = await done("repos", "POST", { name: "Site" });
  insert(4);
  const values = { a: { type: "issue", priority: "high", assignee_id: sam }, b: { type: "idea", priority: "low", project_id: site.id }, c: { project_id: null, assignee_id: sam }, d: { priority: null, assignee_id: "" } };
  Object.entries(values).forEach(([title, over], n) => set(`wrk_${1001 + n}`, { title, ...over }));
  const cases: [string, string][] = [
    ["", "abcd"], ["type=issue", "a"], ["type=issue&type=idea", "ab"], ["type=issue&priority=low", ""], ["type=issue&priority=low&priority=high", "a"],
    [`person=${sam}`, "ac"], ["person=none", "bd"], [`person=none&person=${sam}`, "abcd"], [`person=${sam}&type=task`, "c"],
    [`repo=none`, "c"], [`repo=${site.id}`, "b"], [`repo=${site.id}&repo=none`, "bc"], [`repo=${app}`, "ad"],
    ["agent=false", "abcd"], ["type=", "abcd"],
    // What isn't there, or isn't there any more, matches nothing.
    ["person=usr_left", ""], ["repo=prj_gone", ""], ["type=epic", ""], ["priority=none", ""], ["person=usr_left&person=none", "bd"],
  ];
  for (const [filter, titles] of cases) assert.deepEqual(await released(filter), [[...titles], titles.length], filter);
  // On a repo's page the repo is the page.
  const { cards } = await closed(`column=${column("released")}&type=idea&type=task`, "repo=site");
  assert.deepEqual(cards.map((one: any) => one.title), ["b"]);
});

test("a filter with many choices works, and one with too many is refused", async () => {
  const { insert, released, refused, column } = await setup();
  insert(2);
  const many = (name: string, count: number) => Array.from({ length: count }, (_, n) => `${name}=x${n}`).join("&");
  const full = ["type", "priority", "person", "repo"].map((name) => `${many(name, 99)}&${name}=${name === "type" ? "task" : name === "priority" ? "medium" : "none"}`).join("&");
  const words = Array.from({ length: 20 }, (_, n) => encodeURIComponent(`é${n}`)).join("+");
  assert.deepEqual(await released(`${full}&find=${words}`), [[], 0]);
  assert.deepEqual((await released(full.replace(/&repo=x\d+|&repo=none/g, "").replace("repo=x0", "")))[1], 2);
  const at = `board/closed?team=SAM&column=${column("released")}`;
  for (const name of ["type", "priority", "person", "repo"]) {
    assert.deepEqual(await refused(`${at}&${many(name, 101)}`, "GET"), [400, `Invalid ${name}: choose at most 100`]);
  }
  assert.deepEqual(await refused(`${at}&find=${"a+".repeat(20)}b`, "GET"), [200, undefined], "a word that comes twice counts once");
  assert.deepEqual(await refused(`${at}&find=${Array.from({ length: 21 }, (_, n) => n).join("+")}`, "GET"), [400, "Invalid find: use at most 20 words and 200 characters"]);
  assert.deepEqual(await refused(`${at}&find=${"a".repeat(201)}`, "GET"), [400, "Invalid find: use at most 20 words and 200 characters"]);
});

test("the board never counts, and reads no closed ticket beyond the 100", async () => {
  const { insert, all, plansOf, board, closed, column } = await setup();
  insert(30, { status: "active" });
  insert(500);
  insert(60, { status: "dropped" });
  const five = `FROM work_items, (SELECT value AS n FROM json_each('[1, 2, 3, 4, 5]'))`;
  all(`INSERT INTO sessions (id, workspace_id, work_item_id, actor_type, actor_name, status, started_at) SELECT 'ses_' || id || n, workspace_id, id, 'agent', 'Codex', 'ended', n ${five}`);
  all(`INSERT INTO handoffs (id, work_item_id, summary, created_at) SELECT 'hnd_' || id || n, id, 'Done', n ${five}`);
  all("UPDATE projects SET merges_checked_at = ?", Date.now()); // Asking GitHub about merges is another matter, every 2 minutes.
  for (const [page, index] of [["team=SAM", "idx_work_team (team_id=? AND status=?)"], ["repo=app", "idx_work_project_status (project_id=? AND status=?)"]]) {
    const plans = await plansOf(() => board(page));
    for (const { sql, plan } of plans) {
      assert.doesNotMatch(sql, /count\(|over \(/i);
      assert.doesNotMatch(sql, /"handoffs"/);
      assert.deepEqual(scans(plan), [], sql);
    }
    const tickets = plans.filter(({ sql }) => /from "work_items"/.test(sql));
    assert.equal(tickets.length, 3);
    for (const { sql, plan } of tickets) assert.deepEqual(plan.filter((step) => /work_items/.test(step)), [`SEARCH work_items USING INDEX ${index}`], sql);
    // The two with closed tickets stop after 50, and any that were updated at the same moment as the 50th: the index has
    // them by that time, so only those of one moment are sorted.
    const latest = tickets.filter(({ sql }) => / limit /.test(sql));
    assert.equal(latest.length, 2);
    for (const { sql, plan } of latest) assert.ok(!plan.includes("USE TEMP B-TREE FOR ORDER BY"), `${sql}\n${plan.join("\n")}`);
    const sessions = plans.filter(({ sql }) => /from "sessions"/.test(sql));
    assert.deepEqual(sessions.map(({ plan }) => plan[0]), ["SEARCH sessions USING INDEX idx_sessions_workspace (workspace_id=? AND status=?)"]);
    assert.equal((await board(page)).cards.length, 130);
  }

  const filters = ["", "find=old", "find=SAM-1100", "find=1100", "type=task&type=issue", "person=none", "person=x&person=none", "repo=none", "repo=x&repo=none", "agent=true"];
  for (const filter of filters) {
    for (const { sql, plan } of await plansOf(() => closed(`column=${column("released")}&${filter}`))) {
      const wide = plan.filter((step) => /work_items/.test(step) && !/\(team_id=\? AND (status|number)=\?\)|\(id=\?\)/.test(step));
      assert.deepEqual([scans(plan), wide], [[], []], `${filter}\n${sql}`);
    }
  }
});

test("another workspace's team or repo is not found", async () => {
  const { relay, ticket, refused, board, column, done } = await setup();
  await ticket("Sam's");
  await done("teams", "POST", { name: "Design" });
  await relay.devSignIn("ana@example.com", "Ana");
  assert.deepEqual((await board("team=ANA")).cards, []);
  assert.deepEqual(await refused("board?team=DES", "GET"), [404, "Team not found"]);
  assert.deepEqual(await refused("board?repo=app", "GET"), [404, "Repo not found"]);
  assert.deepEqual(await refused("board/closed?repo=app&status=released", "GET"), [404, "Repo not found"]);
  assert.deepEqual(await refused(`board/closed?team=ANA&column=${column("released")}`, "GET"), [404, "Column not found"]);
});

test("an address that names no page, no list or no place in it is refused", async () => {
  const { refused, column } = await setup();
  const released = `column=${column("released")}`;
  const cases = {
    "board": "Invalid page: name a team or a repo",
    "board?project=launch": "Invalid page: name a team or a repo",
    "board/closed?team=SAM": "Invalid column: name one of this board's closed columns",
    "board/closed?team=SAM&status=released": "Invalid column: name one of this board's closed columns",
    [`board/closed?team=SAM&column=${column("next")}`]: "Invalid column: name one of this board's closed columns",
    [`board/closed?team=SAM&${released}&skip=-1`]: "Invalid skip: use a whole number, 0 for the first",
    [`board/closed?team=SAM&${released}&skip=1.5`]: "Invalid skip: use a whole number, 0 for the first",
    [`board/closed?team=SAM&${released}&skip=many`]: "Invalid skip: use a whole number, 0 for the first",
  };
  for (const [path, error] of Object.entries(cases)) assert.deepEqual(await refused(path, "GET"), [400, error], path);
});

test("a page can ask its team or repo for what is around the board, which reads no ticket", async () => {
  const { ticket, insert, done, plansOf } = await setup();
  await ticket();
  insert(2);
  const old = { team: await done("teams/SAM"), repo: await done("repos/app") };
  assert.deepEqual([old.team.items.length, old.team.closed], [3, { released: 2, dropped: 0 }]);
  assert.deepEqual([old.repo.items.length, old.repo.closed], [3, { released: 2, dropped: 0 }]);
  for (const [path, before] of [["teams/SAM", old.team], ["repos/app", old.repo]] as const) {
    let reply: any;
    const plans = await plansOf(async () => (reply = await done(`${path}?items=0`)));
    // Sessions without a task look for the repo of the ticket they have, by its id, and they have none.
    for (const { sql } of plans) assert.doesNotMatch(sql, /from "?work_items/, path);
    const { items, closed, closedByColumn, ...around } = before;
    assert.deepEqual(reply, around, path);
  }
  assert.deepEqual(Object.keys((await done("repos/app?items=0"))).sort(), ["brief", "repo", "untracked"]);
});

test("a board that hasn't changed is answered without a body, and opening one checks its merges", async () => {
  const { relay, token, ticket, board, card } = await setup();
  const { id } = await ticket("Search", { status: "active" });
  await relay.call(token, "leave_handoff", { id, summary: "Finished", remaining: [], gitBranch: "search" });
  relay.github.commits["a".repeat(40)] = { date: new Date().toISOString(), onMain: true };
  relay.github.pulls.push({ number: 34, branch: "search", base: "main", mergedAt: new Date(Date.now() + 60_000).toISOString(), commits: ["a".repeat(40)] });
  await board();
  assert.deepEqual((await card(id)).state, { kind: "proof", verdict: "none", pr: 34 });
  const etag = (await relay.api("board?team=SAM")).headers.get("etag")!;
  assert.equal((await relay.api("board?team=SAM", { headers: { "if-none-match": etag } })).status, 304);
});
