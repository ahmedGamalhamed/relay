// The app's screens for teams, columns and repos: the rules they go by, and the replies made for them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { backlogRows, boardColumns, closedOf, columnAfter, columnOn, droppedOn, howMany, inColumns, isMissing, newTicketColumn, latestOf, newTicketTeam, onScreen, readHome, readMe, readTicket, repoAddress, repoFields, repoQuery, repoWarning, teamGroups, triageState, verdictWords, whyEmpty } from "../apps/web/src/app/logic.ts";
import { samsTeams, scans } from "./support/teams.mts";

const team = (name: string, key: string, over = {}) => ({ id: `team_${key}`, name, key, triage: true, position: 0, mine: true, inTriage: 0, ...over });
const eng = team("Engineering", "ENG");
const design = team("Design", "DES");
const column = (teamId: string, name: string, status: any, over = {}) => ({ id: `col_${name}`, teamId, name, status, position: 0, hidden: false, ...over });
const STATUSES = ["inbox", "backlog", "next", "active", "blocked", "built", "released", "dropped"];
const engColumns = [...STATUSES.map((status) => column(eng.id, status, status)), column(eng.id, "In review", "built")];

test("an address from when repos were called projects opens the repo, with its tab and place", () => {
  assert.equal(repoAddress({ pathname: "/app/projects/app", search: "?tab=notes", hash: "#n1" }), "/app/repos/app?tab=notes#n1");
  assert.equal(repoAddress({ pathname: "/app/projects/projects", search: "", hash: "" }), "/app/repos/projects");
});

test("the app can show an old Worker's reply, which a new page gets during a deploy", () => {
  const app = { id: "prj_1", name: "App" };
  const old = readMe({ user: { id: "usr_1" }, projects: [app] });
  assert.deepEqual([old.user, old.repos, old.teams, old.columns], [{ id: "usr_1" }, [app], [], []]);
  const [team, column] = [{ id: "team_1" }, { id: "col_1" }];
  assert.deepEqual(readMe({ repos: [app], teams: [team], columns: [column] }), { repos: [app], teams: [team], columns: [column] });

  const home = readHome({ projects: [app], backlog: 2, backlogByProject: { prj_1: 2 } });
  assert.deepEqual([home.repos, home.backlogByRepo, home.backlogByTeam], [[app], { prj_1: 2 }, undefined]);
  assert.deepEqual(readHome({ repos: [app], backlogByRepo: { prj_1: 1 }, backlogByTeam: { team_1: 3 } }), { repos: [app], backlogByRepo: { prj_1: 1 }, backlogByTeam: { team_1: 3 } });
});

test("what an old Worker has no address for isn't said to be gone", () => {
  assert.equal(isMissing({ status: 404, message: "Repo not found" }), true);
  assert.equal(isMissing({ status: 404, message: "Not found" }), false);
  assert.equal(isMissing({ status: 500, message: "Repo not found" }), false);
  assert.equal(isMissing(null), false);
});

test("sidebar groups", () => {
  assert.deepEqual(teamGroups([eng]), [{ heading: "Tickets", links: ["Triage", "Board"] }]);
  assert.deepEqual(teamGroups([eng, design]).map((g) => g.heading), ["Engineering", "Design"]);
  assert.deepEqual(teamGroups([{ ...eng, triage: false }])[0].links, ["Board"]);
  // Teams you are in, or all of them when you are in none.
  assert.deepEqual(teamGroups([eng, { ...design, mine: false }]).map((g) => g.heading), ["Engineering"]);
  assert.deepEqual(teamGroups([eng, design].map((one) => ({ ...one, mine: false }))).map((g) => g.heading), ["Engineering", "Design"]);
  // From an old Worker, which has no boards.
  assert.deepEqual(teamGroups([]), [{ heading: "Tickets", links: ["Triage"] }]);
});

test("a board with one team uses its columns, with several the eight statuses", () => {
  const all = [...engColumns, column(design.id, "Done", "released")];
  assert.deepEqual(boardColumns([eng], all).map(({ id }) => id), engColumns.map(({ id }) => id));
  const eight = boardColumns([eng, design], all);
  assert.deepEqual(eight.map(({ id, status, hidden }) => [id, status, hidden]), STATUSES.map((status) => [status, status, false]));
  assert.deepEqual(eight.map(({ name }) => name), ["Triage", "Backlog", "Next", "Active", "Blocked", "Built", "Released", "Dropped"]);
  assert.deepEqual(boardColumns([], []), eight, "an old Worker's reply has no columns");
});

test("a ticket is in the column it was put in, or in the first of its status when that is gone", () => {
  const columns = boardColumns([eng], engColumns);
  const id = (item: { status: string; columnId?: string | null }, on = columns) => columnOn(item, on)?.id;
  assert.equal(id({ status: "built", columnId: "col_In review" }), "col_In review");
  assert.equal(id({ status: "built", columnId: "col_deleted" }), "col_built");
  assert.equal(id({ status: "next", columnId: "col_In review" }), "col_next", "a column of another status");
  assert.equal(id({ status: "built" }), "col_built", "an old Worker's ticket");
  assert.equal(id({ status: "built", columnId: "col_In review" }, boardColumns([eng, design], engColumns)), "built");
});

test("a card dropped on a column of its status changes only the column, and on another one its status too", () => {
  const [built, review, released, next] = ["built", "In review", "released", "next"].map((name) => boardColumns([eng], engColumns).find((one) => one.name === name)!);
  const card = { id: "wrk_1", status: "built", columnId: built.id, proof: '{"verdict":"verified"}' };
  assert.deepEqual(droppedOn(card, review), { card: { ...card, columnId: review.id }, change: { columnId: review.id } });
  assert.equal(verdictWords(droppedOn(card, review).card), "Verified");
  const shipped = droppedOn(card, released);
  assert.deepEqual(shipped.change, { status: "released", columnId: released.id });
  assert.equal(verdictWords(shipped.card), "Verified");
  // The server judges it anew when it comes back.
  assert.equal(verdictWords(droppedOn(droppedOn(card, next).card, built).card), null);
  // On a board for several teams there are only statuses.
  assert.deepEqual(droppedOn(card, boardColumns([], [])[2]).change, { status: "next" });
});

test("a hidden column says at once how many tickets it has, and Triage that is off shows only with tickets", () => {
  const hidden = engColumns.map((one) => (one.name === "backlog" ? { ...one, hidden: true } : one));
  const columns = boardColumns([{ ...eng, triage: false }], hidden);
  const names = (items: any[]) => inColumns(columns, items).filter((one) => one.column.hidden).map((one) => [one.column.name, one.items.length]);
  assert.deepEqual(names([]), [["backlog", 0]]);
  assert.deepEqual(names([{ status: "backlog", columnId: null }, { status: "next" }]), [["backlog", 1]]);
  // A Worker from before teams can still put one there.
  assert.deepEqual(names([{ status: "inbox" }]), [["inbox", 1], ["backlog", 0]]);
});

test("a column with only the latest finished tickets says so, also when it is hidden or shares its status", () => {
  const items = [...Array(50).fill({ status: "released" }), { status: "next" }];
  const closed = closedOf({ items, closed: { released: 312, dropped: 0 } }, boardColumns([], []));
  assert.deepEqual(closed, { released: { loaded: 50, all: 312 }, dropped: { loaded: 0, all: 0 } });
  assert.equal(howMany(50, closed.released), 312);
  assert.equal(howMany(20, closed.released), 20, "a filter hides some, and nobody knows how many older ones fit it");
  assert.equal(howMany(4, undefined), 4);
  // A card that was just moved here isn't counted yet.
  assert.equal(howMany(1, { loaded: 1, all: 0 }), 1);
  assert.deepEqual(closedOf({ items }, boardColumns([], [])), {}, "an old Worker sends them all");
});

test("Home's Backlog leads to the board of each repo with one team, and to each team's with several", () => {
  const home = { repos: [{ id: "prj_1", name: "App", slug: "app" }], backlog: 5, backlogByRepo: { prj_1: 3 }, backlogByTeam: { team_ENG: 4, team_DES: 1 } } as any;
  assert.deepEqual(backlogRows(home, [eng]), [{ name: "App", to: "/app/repos/app", many: 3 }, { name: "No repo", to: "/app/team/ENG", many: 2 }]);
  assert.deepEqual(backlogRows(home, [eng, design, team("Ops", "OPS")]), [{ name: "Engineering", to: "/app/team/ENG", many: 4 }, { name: "Design", to: "/app/team/DES", many: 1 }]);
  assert.deepEqual(backlogRows({ ...home, backlogByTeam: undefined }, []), [{ name: "App", to: "/app/repos/app", many: 3 }, { name: "No repo", to: null, many: 2 }]);
  assert.equal(backlogRows({ repos: [] } as any, []), null);
});

test("me carries the columns of every team, in the order of their statuses", async () => {
  const { done, first, relay } = await samsTeams();
  const { id } = await done("teams", "POST", { name: "Design", shipsCode: false });
  await done("teams/DES/columns", "POST", { name: "In review", status: "active" });
  const { columns } = await done("me");
  const of = (teamId: string) => columns.filter((one: any) => one.teamId === teamId).map((one: any) => one.name);
  assert.deepEqual(of(first), ["Triage", "Backlog", "Next", "Active", "Blocked", "Built", "Released", "Dropped"]);
  assert.deepEqual(of(id), ["Triage", "Backlog", "Next", "Active", "In review", "Blocked", "Built", "Done", "Dropped"]);
  assert.deepEqual(Object.keys(columns[0]).sort(), ["hidden", "id", "name", "position", "status", "teamId"]);
  await relay.devSignIn("ana@example.com", "Ana");
  assert.equal((await done("me")).columns.length, 8);
});

test("a team's Triage has only its waiting tickets, and a former key finds it", async () => {
  const { relay, done, refused, ticket, plansOf } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const old = await ticket("Old", { status: "inbox" });
  const late = await ticket("Late", { status: "inbox", repoId: null, team: "SAM" });
  await relay.sqlite.exec("UPDATE work_items SET updated_at = number");
  await ticket("Sorted");
  await ticket("Theirs", { status: "inbox", team: "DES" });
  await done("teams/SAM", "PATCH", { key: "ENG" });
  const page = await done("teams/sam/triage");
  assert.deepEqual([page.team.key, page.items.map((item: any) => [item.id, item.number])], ["ENG", [[late.id, "ENG-2"], [old.id, "ENG-1"]]]);
  const etag = (await relay.api("teams/ENG/triage")).headers.get("etag")!;
  assert.equal((await relay.api("teams/ENG/triage", { headers: { "if-none-match": etag } })).status, 304);
  assert.deepEqual(await refused("teams/NONE/triage", "GET"), [404, "Team not found"]);
  const plans = (await plansOf(() => done("teams/ENG/triage"))).filter(({ sql }) => /from "work_items"/.test(sql));
  assert.ok(plans.length);
  for (const { sql, plan } of plans) assert.deepEqual([scans(plan), plan.filter((step) => /work_items .*\(workspace_id=\?\)/.test(step))], [[], []], sql);
});

test("Home counts Backlog by team too", async () => {
  const { done, ticket, app, first } = await samsTeams();
  const { id } = await done("teams", "POST", { name: "Design" });
  for (const over of [{ team: "SAM" }, { team: "DES" }, { team: "DES" }, { team: "DES", repoId: null }]) await ticket("Later", { status: "backlog", ...over });
  const home = await done("home");
  assert.deepEqual([home.backlog, home.backlogByRepo, home.backlogByTeam], [4, { [app]: 3 }, { [first]: 1, [id]: 3 }]);
});

test("Capture starts with the team and the repo on screen, or else with your first team", () => {
  const app = { id: "prj_1", slug: "app", teamId: design.id } as any;
  const site = { id: "prj_2", slug: "site", teamId: null } as any;
  const me = { repos: [app, site], teams: [eng, { ...design, mine: false }, team("Ops", "OPS")] } as any;
  assert.deepEqual(onScreen("/app/repos/app", me), { repoId: "prj_1", teamId: undefined });
  assert.deepEqual(onScreen("/app/team/DES", me), { repoId: undefined, teamId: design.id });
  for (const path of ["/app/team/des/triage", "/app/settings/teams/DES", "/app/work/DES-7", "/app/work/des-7"]) assert.equal(onScreen(path, me).teamId, design.id, path);
  for (const path of ["/app", "/app/inbox", "/app/work/wrk_1", "/app/team/GONE", "/app/repos/gone"]) assert.deepEqual(onScreen(path, me), { repoId: undefined, teamId: undefined }, path);

  assert.equal(newTicketTeam(me, { teamId: design.id })?.key, "DES");
  assert.equal(newTicketTeam(me, { repoId: "prj_1" })?.key, "DES", "a repo has a team for its new tickets");
  assert.equal(newTicketTeam(me, { repoId: "prj_2" })?.key, "ENG", "a repo without one has the first");
  assert.equal(newTicketTeam(me, {})?.key, "ENG");
  assert.equal(newTicketTeam({ ...me, teams: [{ ...eng, mine: false }, design] }, {})?.key, "DES");
  assert.equal(newTicketTeam({ ...me, teams: [] }, {}), undefined, "an old Worker's reply has none");
});

test("a new ticket goes to the column it is added from, and in another team to the first of its status", () => {
  const columns = boardColumns([eng], engColumns);
  assert.equal(newTicketColumn(columns, { id: "col_In review", status: "built" }).id, "col_In review");
  assert.equal(newTicketColumn(columns, { id: "col_elsewhere", status: "built" }).id, "col_built");
  assert.equal(newTicketColumn(boardColumns([{ ...eng, triage: false }], engColumns), { id: "inbox", status: "inbox" }).id, "col_backlog");
  assert.equal(newTicketColumn(boardColumns([], []), { id: "backlog", status: "backlog" }).id, "backlog");
});

test("a ticket is added to a column of the team on screen in a workspace with several teams, with a repo or without", async () => {
  const { done, refused, place, app } = await samsTeams();
  await done("teams", "POST", { name: "Design" });
  const review = await done("teams/DES/columns", "POST", { name: "In review", status: "built" });
  const me = readMe(await done("me"));
  const des = me.teams.find((one) => one.key === "DES")!;
  assert.match((await refused("work", "POST", { type: "task", title: "Logo", repoId: null }))[1], /^Invalid team: /);
  for (const repoId of [app, null]) {
    const at = newTicketColumn(boardColumns([des], me.columns), { id: review.id, status: "built" });
    const made = await done("work", "POST", { type: "task", title: "Logo", repoId, team: des.id, status: at.status, columnId: at.id });
    assert.deepEqual([made.repoId, made.teamId, place(made.id)], [repoId, des.id, ["built", "In review"]]);
  }
});

test("the settings say which column a deleted one's tickets go to, as the server moves them", async () => {
  const { done, row, first } = await samsTeams();
  for (const name of ["In review", "In QA"]) await done("teams/SAM/columns", "POST", { name, status: "built" });
  const columns = async () => readMe(await done("me")).columns.filter((one) => one.teamId === first);
  const named = async (name: string) => (await columns()).find((one) => one.name === name)!;
  assert.equal(columnAfter(await columns(), (await named("Next")).id), undefined, "the only one of its status stays");
  // The next one of its status, and for the last the one before it.
  for (const name of ["Built", "In QA"]) {
    const { id } = await named(name);
    const said = columnAfter(await columns(), id)!;
    const ticket = await done("work", "POST", { type: "task", title: name, columnId: id });
    assert.equal(ticket.columnId, id);
    await done(`columns/${id}`, "DELETE");
    assert.deepEqual([said.name, row(ticket.id).column_id], ["In review", said.id], name);
  }
});

test("changing the repo of a ticket asks first when that clears its proof or its merge", () => {
  const OLD = "Its proof and merge are from the old repo and won't count here.";
  const [checked, plain] = [{ requiredChecks: ["pnpm test"] }, { requiredChecks: [] }] as any[];
  const item = { repoId: "prj_1", status: "built", proof: null as string | null, mergedAt: null as number | null };
  const verified = '{"verdict":"verified"}';
  assert.equal(repoWarning(item, plain), null);
  assert.equal(repoWarning({ ...item, proof: '{"verdict":"none"}' }, plain), null);
  for (const known of [{ proof: verified }, { proof: '{"verdict":"unverified"}' }, { mergedAt: 1 }]) {
    for (const repo of [plain, checked, null]) assert.equal(repoWarning({ ...item, ...known }, repo), OLD);
  }
  // From no repo there is no old one. A verdict stays, unless the repo lists checks that nobody asked for then.
  assert.equal(repoWarning({ ...item, repoId: null, proof: verified }, plain), null);
  assert.equal(repoWarning({ ...item, repoId: null, proof: verified }, checked), "Its proof was given without this repo's checks and won't count here.");
  assert.equal(repoWarning({ ...item, repoId: null }, checked), null);
});

test("what the page warns of is what the server clears", async () => {
  const { done, ticket, row, app, all } = await samsTeams();
  const site = await done("repos", "POST", { name: "Site" });
  await done("repos/site", "PATCH", { requiredChecks: ["pnpm test"] });
  const given = async (over: Record<string, unknown>) => {
    const { id } = await ticket("Search", { status: "built", ...over });
    all("UPDATE work_items SET proof = ? WHERE id = ?", '{"verdict":"verified","reason":"","checks":[]}', id);
    return id;
  };
  const me = readMe(await done("me"));
  const repoOf = (id: string | null) => me.repos.find((repo) => repo.id === id) ?? null;
  for (const [from, to] of [[app, site.id], [app, null], [null, app], [null, site.id]]) {
    const id = await given({ repoId: from });
    const warns = repoWarning((await done(`work/${id}`)).item, repoOf(to)) !== null;
    await done(`work/${id}`, "PATCH", { repoId: to });
    assert.equal(JSON.parse(row(id).proof).verdict !== "verified", warns, `${from} to ${to}`);
  }
});

test("a tab from before the deploy still gets its projects, or it would go blank", async () => {
  const { done, ticket, app } = await samsTeams();
  await ticket("Later", { status: "backlog" });
  await ticket("Without", { status: "backlog", repoId: null, team: "SAM" });
  const [me, home] = [await done("me"), await done("home")];
  assert.equal(me.repos.length, 1);
  assert.deepEqual([me.projects, home.projects, home.backlogByProject], [me.repos, home.repos, { [app]: 1 }]);
  assert.deepEqual(readHome(home).backlogByRepo, { [app]: 1 });
});

test("a rule, a note or a page goes to its repo on an old Worker too, which would take one without projectId for the whole workspace's", async () => {
  assert.deepEqual(repoFields("prj_1"), { repoId: "prj_1", projectId: "prj_1" });
  assert.deepEqual(repoFields(undefined), { repoId: null, projectId: null });
  assert.equal(repoQuery("prj_1"), "repoId=prj_1&projectId=prj_1");
  for (const screen of ["ContextScreen", "NotesPanel", "RecentChanges"]) {
    const text = readFileSync(new URL(`../apps/web/src/app/screens/${screen}.tsx`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\?repoId=|repoId: repoId/, screen);
  }

  // The server goes by the new name when it gets both.
  const { done, app } = await samsTeams();
  const other = await done("repos", "POST", { name: "Other" });
  for (const path of ["notes", "context", "rules"]) {
    const made = await done(path, "POST", { title: "Both", body: "x", repoId: app, projectId: other.id });
    assert.equal(made.repoId, app, path);
    const read = async (query: string) => (await done(`${path}?${query}`)).map((one: any) => one.id);
    assert.ok((await read(`repoId=${app}&projectId=${other.id}`)).includes(made.id), path);
    assert.ok(!(await read(`repoId=${other.id}&projectId=${app}`)).includes(made.id), path);
  }
  assert.deepEqual(await done(`changes?repoId=${app}&projectId=${other.id}`), await done(`changes?repoId=${app}`));
});

test("a hidden column that is empty says why", () => {
  assert.equal(whyEmpty(0, undefined), "No tickets in this column");
  assert.equal(whyEmpty(3, undefined), "None of its tickets fit the filters");
  assert.equal(whyEmpty(50, { loaded: 50, all: 312 }), "None of the latest tickets fit the filters");
  assert.equal(whyEmpty(0, { loaded: 0, all: 4 }), "No recent tickets in this column");
  assert.equal(whyEmpty(0, { loaded: 0, all: 0 }), "No tickets in this column");
});

test("the sidebar's Triage counts are compared with the tickets on screen", () => {
  const [one, two, ops] = [{ ...eng, inTriage: 1 }, design, team("Ops", "OPS", { mine: false })];
  const waits = (...ids: (string | null)[]) => ids.map((teamId) => ({ status: "inbox", teamId }));
  const same = (items: any[], teams: any[], backlog?: Record<string, number>) => {
    const { shown, known } = triageState(items, teams, backlog);
    return shown === known;
  };
  assert.equal(same(waits(eng.id), [one, two, ops]), true);
  assert.equal(same(waits(eng.id, eng.id), [one, two, ops]), false, "an agent filed one");
  assert.equal(same([], [one, two, ops]), false, "someone sorted it");
  assert.equal(same(waits(eng.id, design.id), [one, two, ops]), false);
  assert.equal(same(waits(eng.id, ops.id), [one, two, ops]), true, "a team outside the sidebar isn't counted");
  assert.equal(same(waits(eng.id, design.id), [one, { ...two, triage: false }]), true, "nor one without Triage");
  assert.equal(same(waits(eng.id, null), [one, two]), true, "an old Worker's ticket has no team");
  // A team that someone else added.
  assert.equal(same(waits(eng.id), [one, two], { [eng.id]: 2, team_NEW: 1 }), false);
  assert.equal(same(waits(eng.id, "team_NEW"), [one, two]), false);
  assert.equal(same(waits(eng.id), [one, two], { [eng.id]: 2, [design.id]: 1 }), true);
  // The page asks again only when `shown` changes, so not for ever when `me` can't agree.
  const ask = () => triageState(waits(eng.id, eng.id), [one, two], { team_NEW: 1 }).shown;
  assert.equal(ask(), ask());
  assert.equal(triageState(waits(eng.id), [{ ...one, inTriage: 7 }, two]).shown, triageState(waits(eng.id), [one, two]).shown);
});

test("finished tickets are counted by column, also the ones that the page doesn't have", async () => {
  const { relay, done, ticket, all, first } = await samsTeams();
  const shipped = await done("teams/SAM/columns", "POST", { name: "Shipped", status: "released" });
  await done(`columns/${shipped.id}`, "PATCH", { hidden: true });
  const ids: string[] = [];
  for (let n = 0; n < 58; n++) ids.push((await ticket(`Released ${n}`, { status: "released", ...(n < 5 && { columnId: shipped.id }) })).id);
  ids.forEach((id, n) => all("UPDATE work_items SET updated_at = ? WHERE id = ?", n, id));
  // As a Worker from before columns leaves them.
  all("UPDATE work_items SET column_id = NULL WHERE id = ?", ids[5]);
  all("UPDATE work_items SET column_id = 'col_gone' WHERE id = ?", ids[6]);
  await ticket("Dropped", { status: "dropped" });
  const me = readMe(await done("me"));
  const released = me.columns.find((one) => one.teamId === first && one.name === "Released")!;
  const columns = boardColumns(me.teams, me.columns);
  for (const path of ["teams/SAM", "repos/app"]) {
    const from = relay.sql().length;
    const page = await done(path);
    assert.equal(relay.sql().slice(from).filter((sql) => /count\(\*\).*from "work_items"/.test(sql)).length, 1, "no further read");
    const closed = closedOf(page, columns);
    assert.deepEqual([closed[released.id], closed[shipped.id]], [{ loaded: 50, all: 53 }, { loaded: 0, all: 5 }], path);
    assert.equal(howMany(0, closed[shipped.id]), 5);
    // On a board by status, both are one column.
    assert.deepEqual(closedOf(page, boardColumns([], [])), { released: { loaded: 50, all: 58 }, dropped: { loaded: 1, all: 1 } });
  }
  assert.equal(latestOf({ shown: 0, loaded: 0, all: 5 }), "5 older tickets, not shown here");
  assert.equal(latestOf({ shown: 0, loaded: 0, all: 1 }), "1 older ticket, not shown here");
  assert.equal(latestOf({ shown: 0, loaded: 0, all: 0 }), null);
});

test("an old Worker's ticket page keeps its repo", () => {
  const project = { id: "prj_1", name: "App" };
  const old = { item: { id: "wrk_1", projectId: "prj_1" }, project, comments: [] };
  const { item, repo, comments } = readTicket(old);
  assert.deepEqual([item.repoId, repo, comments], ["prj_1", project, []]);
  const now = readTicket({ item: { id: "wrk_1", repoId: null }, repo: null });
  assert.deepEqual([now.item.repoId, now.repo], [null, null]);
});
