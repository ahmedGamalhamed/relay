// The order of the tickets in a column: where each goes, and that nothing else changes with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { live, rows } from "./support/databases.mts";
import { startRelay } from "./support/relay.mts";
import { samsTeams, scans } from "./support/teams.mts";

const { eq } = await import("../apps/web/node_modules/drizzle-orm/index.js");
const { createDb } = await import("../apps/web/src/db/index.ts");
const { ensureSchema } = await import("../apps/web/src/db/migrate.ts");
const { workItems } = await import("../apps/web/src/db/schema.ts");
const { handleApi } = await import("../apps/web/src/lib/api.ts");
const { columnOf, columnsOf } = await import("../apps/web/src/lib/columns.ts");
const { byPlace, placeFor, setPlace, workOrder } = await import("../apps/web/src/lib/place.ts");
const { changeTicket } = await import("../apps/web/src/lib/ticket-change.ts");
const { setStatus } = await import("../apps/web/src/lib/work-status.ts");

const SAM = { type: "human", name: "Sam" } as const;
type At = Parameters<typeof placeFor>[2];

// Every look at the clock is a millisecond later, so that tickets made in a row never get the same moment.
let clock = Date.now();
Date.now = () => ++clock;

async function setup() {
  const sams = await samsTeams();
  const { db, workspace, first, all, ticket, row } = sams;
  const column = (status: string, team = first) => `col_${team}_${status}`;
  /** The titles in a column from the top, as the app would show them. */
  const order = async (id: string) => {
    const columns = await columnsOf(db, workspace);
    const items = await db.select().from(workItems).orderBy(byPlace);
    return items.filter((item) => columnOf(item, columns)?.id === id).map((item) => item.title);
  };
  const read = async (id: string) => (await db.select().from(workItems).where(eq(workItems.id, id)).get())!;
  /** Moves a ticket to a place in Next, as the board will. */
  const drop = async (id: string, at: At) => {
    const { places: [place] } = await placeFor(db, column("next"), at);
    const item = await read(id);
    if (item.columnId === column("next")) await setPlace(db, item, place);
    else await setStatus(db, item, "next", SAM, { column: column("next"), place });
  };
  /** Tickets with these titles in a column, the first one at the top. Gives their ids. */
  const fill = async (titles: string[], over: Record<string, unknown> = {}) => {
    const ids: Record<string, string> = {};
    for (const title of [...titles].reverse()) ids[title] = (await ticket(title, over)).id;
    return ids;
  };
  const addColumn = (id: string, name: string, status: string, position: number, team = first) =>
    all("INSERT INTO board_columns (id, workspace_id, team_id, name, status, position) VALUES (?, ?, ?, ?, ?, ?)", id, workspace, team, name, status, position);
  /** The titles of the Next tickets in the brief that a session in this repo starts with. */
  const briefNext = async (repo: string) => {
    const body = { v: "1.0.0", agent: "claude-code", session: "s1", folder: "f1", machine: "studio", sentAt: Date.now(), source: "startup", project: repo };
    const headers = { authorization: `Bearer ${sams.token}`, "content-type": "application/json" };
    const res = await handleApi(new Request("https://relay.test/api/agent/start", { method: "POST", headers, body: JSON.stringify(body) }), "agent/start");
    const { text } = (await res.json()) as { text: string };
    return [...text.matchAll(/^- (.+) \(.*wrk_\S+\): next$/gm)].map(([, title]) => title);
  };
  /** The titles of the Next tickets, from every list that has them. */
  const nextLists = async () => ({
    open_project: nextOf((await sams.ok("open_project", { project: "app" })).work),
    brief: await briefNext("app"),
    get_now: titles((await sams.ok("get_now", {})).next.work),
    list_work: titles((await sams.ok("list_work", { status: "next" })).work),
    home: titles((await sams.done("home")).next),
  });
  const without = (id: string, ...names: string[]) => Object.fromEntries(Object.entries(row(id)).filter(([name]) => !names.includes(name)));
  return { ...sams, column, order, read, drop, fill, addColumn, briefNext, nextLists, without };
}

test("existing tickets start in the order they show today", async () => {
  const { sqlite, env } = startRelay((sqlite) => {
    live(sqlite);
    sqlite.exec(`
      INSERT INTO workspaces (id, name, slug, created_at) VALUES ('w1', 'Acme', 'acme', 1);
      INSERT INTO work_items (id, workspace_id, type, title, status, created_at, updated_at)
        VALUES ('a', 'w1', 'task', '10', 'next', 1, 10), ('b', 'w1', 'task', '30', 'next', 2, 30), ('c', 'w1', 'task', '20', 'next', 3, 20);`);
  });
  const db = createDb(env.DB as any);
  const titles = async () => (await db.select().from(workItems).orderBy(byPlace)).map((item) => item.title);
  await ensureSchema(env.DB as any);
  assert.deepEqual(await titles(), ["30", "20", "10"]);
  // Only once: a later start leaves the order that people made since.
  sqlite.exec("UPDATE work_items SET place = -99 WHERE id = 'a'; UPDATE work_items SET updated_at = 500 WHERE id = 'c'");
  await ensureSchema(env.DB as any);
  assert.deepEqual(await titles(), ["10", "30", "20"]);
  assert.deepEqual(rows(sqlite, "SELECT typeof(place) AS type FROM work_items GROUP BY 1"), [{ type: "real" }]);
});

test("a claim, a merge, a handoff, create_work and a person's move each go to the top", async () => {
  const { relay, all, ok, done, app, column, order, fill, addColumn } = await setup();
  addColumn("col_soon", "Soon", "next", 9);
  const { id } = await fill(["id"], { status: "backlog" });
  for (const status of ["next", "active", "blocked", "built", "inbox"]) await fill([`${status} 1`, `${status} 2`], { status });

  await ok("claim_work", { id });
  assert.deepEqual(await order(column("active")), ["id", "active 1", "active 2"]);
  await ok("leave_handoff", { id, summary: "Stuck", blockers: ["Key"] });
  assert.deepEqual(await order(column("blocked")), ["id", "blocked 1", "blocked 2"]);
  await done(`work/${id}`, "PATCH", { status: "next" });
  assert.deepEqual(await order(column("next")), ["id", "next 1", "next 2"]);
  await done(`work/${id}`, "PATCH", { columnId: "col_soon" });
  await done(`work/${id}`, "PATCH", { columnId: column("next") });
  assert.deepEqual(await order(column("next")), ["id", "next 1", "next 2"]);
  await ok("create_work", { project: "app", type: "task", title: "made" });
  assert.deepEqual(await order(column("inbox")), ["made", "inbox 1", "inbox 2"]);
  await done("work", "POST", { repoId: app, type: "task", title: "mine", columnId: column("next") });
  assert.deepEqual(await order(column("next")), ["mine", "id", "next 1", "next 2"]);

  const hour = 3_600_000;
  await ok("claim_work", { id });
  await ok("leave_handoff", { id, summary: "Done", gitBranch: "feature" });
  all("UPDATE work_items SET created_at = created_at - ?", 3 * hour);
  all("UPDATE handoffs SET created_at = created_at - ?", 2 * hour);
  relay.github.pulls.push({ number: 34, branch: "feature", base: "main", mergedAt: new Date(Date.now() - hour).toISOString(), commits: ["a".repeat(40)] });
  await done("repos/app");
  assert.deepEqual(await order(column("built")), ["id", "built 1", "built 2"]);
});

test("setting the column or status a ticket already has leaves its place", async () => {
  const { done, ok, column, order, row, history, fill } = await setup();
  const { B } = await fill(["A", "B", "C"]);
  const before = row(B);
  await done(`work/${B}`, "PATCH", { columnId: column("next") });
  assert.deepEqual(row(B), before);
  await done(`work/${B}`, "PATCH", { status: "next" });
  await done(`work/${B}`, "PATCH", { title: "B", columnId: column("next") });
  assert.equal(row(B).place, before.place);
  assert.deepEqual(await order(column("next")), ["A", "B", "C"]);
  assert.deepEqual(history(B), ["Sam: Created task"]);

  const active = await fill(["D", "E"], { status: "active" });
  await ok("claim_work", { id: active.E });
  assert.deepEqual(await order(column("active")), ["D", "E"]);
});

test("a ticket goes directly after its neighbour, past one the person couldn't see", async () => {
  const { column, order, fill, drop } = await setup();
  const { A, B, X, Y } = await fill(["A", "hidden", "B", "X", "Y"]);
  await drop(X, { after: A, before: B });
  assert.deepEqual(await order(column("next")), ["A", "X", "hidden", "B", "Y"]);
  await drop(Y, { before: B });
  assert.deepEqual(await order(column("next")), ["A", "X", "hidden", "Y", "B"]);
  await drop(A, { after: B });
  assert.deepEqual(await order(column("next")), ["X", "hidden", "Y", "B", "A"]);
  // The first place, and still under what goes to the top next.
  await drop(B, { before: X });
  assert.deepEqual(await order(column("next")), ["B", "X", "hidden", "Y", "A"]);
  await fill(["new"]);
  assert.deepEqual(await order(column("next")), ["new", "B", "X", "hidden", "Y", "A"]);
});

test("with the first neighbour gone it uses the other, and with both gone the top", async () => {
  const { relay, db, done, column, order, fill, drop } = await setup();
  const { A, C, X } = await fill(["A", "B", "C", "D", "X"]);
  await done(`work/${A}`, "PATCH", { status: "active" });
  await drop(X, { after: A, before: C });
  assert.deepEqual(await order(column("next")), ["B", "X", "C", "D"]);
  await done(`work/${C}`, "PATCH", { status: "active" });
  await drop(X, { after: A, before: C });
  assert.deepEqual(await order(column("next")), ["X", "B", "D"]);
  // Nothing is read to go to the top.
  const trips = relay.trips();
  const { places: [top] } = await placeFor(db, column("next"), {});
  assert.equal(relay.trips(), trips);
  assert.equal(top, -clock);
});

test("sixty drops into one gap keep the order people saw", async () => {
  const { all, column, order, fill, drop } = await setup();
  const { A } = await fill(["A", "B"]);
  const updated = () => all("SELECT id, updated_at FROM work_items WHERE title IN ('A', 'B') ORDER BY id");
  const before = updated();
  const names = Array.from({ length: 60 }, (_, i) => `n${i}`);
  const ids = await fill(names, { status: "backlog" });
  for (const [i, name] of names.entries()) {
    await drop(ids[name], { after: A });
    assert.deepEqual(await order(column("next")), ["A", ...names.slice(0, i + 1).reverse(), "B"]);
  }
  assert.deepEqual(updated(), before);
  // The column was numbered again on the way, and the top is still the top.
  await fill(["new"]);
  assert.equal((await order(column("next")))[0], "new");
});

test("several tickets at once keep their order, wherever they go", async () => {
  const { all, db, column, order, read, fill } = await setup();
  const ids = await fill(["A", "B", "C"]);
  const many = await fill(["x", "y", "z"], { status: "backlog" });
  const move = async (at: At) => {
    const { places } = await placeFor(db, column("next"), at, 3);
    for (const [i, id] of Object.keys(many).reverse().entries()) await setStatus(db, await read(many[id]), "next", SAM, { column: column("next"), place: places[i] });
    return order(column("next"));
  };
  assert.deepEqual(await move({ after: ids.A }), ["A", "x", "y", "z", "B", "C"]);
  assert.deepEqual(await move({ after: ids.C }), ["A", "B", "C", "x", "y", "z"]);
  assert.deepEqual(await move({}), ["x", "y", "z", "A", "B", "C"]);
  assert.deepEqual(await move({ before: ids.B }), ["A", "x", "y", "z", "B", "C"]);
  assert.deepEqual(await move({ before: ids.A }), ["x", "y", "z", "A", "B", "C"]);
  // Too close together for three, but not for one.
  all("UPDATE work_items SET place = CASE id WHEN ? THEN -1000 WHEN ? THEN -999.997 ELSE place END", ids.A, ids.B);
  all("UPDATE work_items SET place = 5 WHERE id = ?", ids.C);
  assert.deepEqual(await move({ after: ids.A }), ["A", "x", "y", "z", "B", "C"]);
});

test("two drops in one gap at once keep both tickets, in one order for everyone", async () => {
  const { all, column, order, row, fill, drop } = await setup();
  const { A, B, X, Y, Z } = await fill(["A", "B", "X", "Y", "Z"]);
  await Promise.all([drop(X, { after: A, before: B }), drop(Y, { after: A, before: B })]);
  const seen = await order(column("next"));
  assert.deepEqual([seen[0], ...seen.slice(1, 3).sort(), ...seen.slice(3)], ["A", "X", "Y", "B", "Z"]);
  assert.deepEqual(await order(column("next")), seen);
  // The same place for both, and there is still room between them.
  all("UPDATE work_items SET place = ? WHERE id = ?", row(X).place, Y);
  const [upper, lower] = X < Y ? ["X", "Y"] : ["Y", "X"];
  await drop(Z, { after: X < Y ? X : Y });
  assert.deepEqual(await order(column("next")), ["A", upper, "Z", lower, "B"]);
});

test("changing the place leaves updated_at, activity, proof and merge fields", async () => {
  const { all, db, ok, column, order, read, row, history, fill, without } = await setup();
  const { A, X } = await fill(["A", "B", "X"], { status: "active" });
  await ok("leave_handoff", { id: X, summary: "Done" });
  await ok("mark_built", { id: X });
  all("UPDATE work_items SET status = 'active', column_id = ?, merged_at = 5, merged_pr = 34, merged_url = 'u', merge_acted = 'built', merge_basis = '[]', merge_checked_at = 6 WHERE id = ?", column("active"), X);
  assert.ok(row(X).proof);
  const before = without(X, "place");
  const lines = history(X);
  const spot = async () => (await placeFor(db, column("active"), { after: A })).places[0];
  await setPlace(db, await read(X), await spot());
  assert.deepEqual(await order(column("active")), ["A", "X", "B"]);
  assert.deepEqual([without(X, "place"), history(X)], [before, lines]);

  // The same as a change to the column it is in.
  const active = (await columnsOf(db, row(X).workspace_id)).find((one) => one.id === column("active"))!;
  const { places: [top] } = await placeFor(db, column("active"), {});
  await changeTicket(db, { id: X }, { column: active, place: top }, SAM);
  assert.deepEqual(await order(column("active")), ["X", "A", "B"]);
  assert.deepEqual([without(X, "place"), history(X)], [before, lines]);
});

test("a place for the column a ticket was in isn't used once it has moved on", async () => {
  const { db, ok, column, order, read, fill } = await setup();
  const { B, C } = await fill(["A", "B", "C"]);
  await fill(["D"], { status: "active" });
  const { places: [place] } = await placeFor(db, column("next"), { after: B });
  const item = await read(C);
  await ok("claim_work", { id: C });
  assert.equal(await setPlace(db, item, place), false);
  assert.deepEqual(await order(column("active")), ["C", "D"]);
});

test("a ticket gets the place it is given when it changes column or team", async () => {
  const { db, done, all, column, order, read, fill, addColumn } = await setup();
  addColumn("col_soon", "Soon", "next", 9);
  const { A } = await fill(["A", "B"]);
  const { X, Y } = await fill(["X", "Y"], { columnId: "col_soon", status: undefined });
  const columns = await columnsOf(db, (await read(X)).workspaceId);
  const next = columns.find((one) => one.id === column("next"))!;
  await changeTicket(db, { id: X }, { column: next, place: (await placeFor(db, next.id, { after: A })).places[0] }, SAM);
  assert.deepEqual(await order(next.id), ["A", "X", "B"]);
  assert.deepEqual(await order("col_soon"), ["Y"]);

  const design = await done("teams", "POST", { name: "Design" });
  await fill(["D", "E"], { team: "DES", repoId: undefined });
  await done(`work/${Y}`, "PATCH", { team: "DES" });
  assert.deepEqual(await order(column("next", design.id)), ["Y", "D", "E"]);
  await done(`work/${X}`, "PATCH", { team: "DES", status: "next" });
  assert.deepEqual(await order(column("next", design.id)), ["X", "Y", "D", "E"]);
  assert.equal(all("SELECT count(*) AS many FROM work_items WHERE place IS NULL")[0].many, 0);
});

test("a ticket an old Worker made or moved is in its column once", async () => {
  const { relay, all, done, workspace, app, column, order, row, history, fill, drop, addColumn } = await setup();
  addColumn("col_soon", "Soon", "next", 9);
  const { X } = await fill(["A", "B", "X"]);
  const { moved } = await fill(["moved"], { status: "active" });
  // It writes neither a place nor a column.
  all("UPDATE work_items SET status = 'next' WHERE id = ?", moved);
  all("INSERT INTO work_items (id, workspace_id, project_id, type, title, status, created_at, updated_at) VALUES ('wrk_old', ?, ?, 'task', 'made', 'next', ?, 1)", workspace, app, Date.now());
  await ensureSchema(relay.env.DB as any);
  assert.equal(row("wrk_old").place, null);
  const seen = await order(column("next"));
  assert.deepEqual([...seen].sort(), ["A", "B", "X", "made", "moved"]);
  assert.deepEqual(await order("col_soon"), []);
  assert.deepEqual(await order(column("active")), []);
  assert.equal(seen[0], "made");

  // Both can be a neighbour, and stay where they are when they are given the status or column they show.
  await drop(X, { after: "wrk_old" });
  assert.deepEqual((await order(column("next"))).slice(0, 2), ["made", "X"]);
  await drop(X, { before: moved });
  const after = await order(column("next"));
  assert.equal(after[after.indexOf("moved") - 1], "X");
  await done(`work/${moved}`, "PATCH", { status: "next" });
  await done("work/wrk_old", "PATCH", { status: "next" });
  assert.equal(row(moved).column_id, column("next"));
  all("UPDATE work_items SET column_id = ? WHERE id = ?", column("active"), moved);
  await done(`work/${moved}`, "PATCH", { columnId: column("next") });
  assert.deepEqual(await order(column("next")), after);
  assert.deepEqual(history(moved), ["Sam: Created task"]);
});

test("tickets that lose their column, team or Triage go to the top of the next one in the order they had", async () => {
  const { relay, db, done, all, column, order, fill, addColumn } = await setup();
  addColumn("col_soon", "Soon", "next", 9);
  await fill(["A", "B"]);
  const soon = await fill(["s1", "s2", "s3"], { columnId: "col_soon", status: undefined });
  const updated = () => all("SELECT id, updated_at FROM work_items ORDER BY id");
  const { places: spot } = await placeFor(db, "col_soon", { after: soon.s3 });
  all("UPDATE work_items SET place = ? WHERE id = ?", spot[0], soon.s1);
  let before = updated();
  await done("columns/col_soon", "DELETE");
  assert.deepEqual(await order(column("next")), ["s2", "s3", "s1", "A", "B"]);
  assert.deepEqual(updated(), before);

  await fill(["b1", "b2"], { status: "backlog" });
  await fill(["i1", "i2"], { status: "inbox" });
  before = updated();
  await done("teams/SAM", "PATCH", { triage: false });
  assert.deepEqual(await order(column("backlog")), ["i1", "i2", "b1", "b2"]);
  assert.deepEqual(updated(), before);

  const design = await done("teams", "POST", { name: "Design" });
  addColumn("col_later", "Later", "next", 10, design.id);
  await fill(["later"], { team: "DES", columnId: "col_later", status: undefined, repoId: undefined });
  await fill(["d1", "d2"], { team: "DES", repoId: undefined });
  before = updated();
  await done("teams/DES", "DELETE", { moveTo: "SAM" });
  assert.deepEqual(await order(column("next")), ["d1", "d2", "later", "s2", "s3", "s1", "A", "B"]);
  assert.deepEqual(updated(), before);
  await relay.settled();
});

test("the blocked reason comes from block_work or the first blocker, and goes when it's unblocked", async () => {
  const { ok, done, row, fill } = await setup();
  const { X } = await fill(["X"]);
  const reason = () => row(X).blocked_reason;
  assert.equal(reason(), null);
  await ok("block_work", { id: X, reason: "Needs the API key" });
  assert.equal(reason(), "Needs the API key");
  // Blocked again without a reason, by a person.
  await done(`work/${X}`, "PATCH", { status: "blocked" });
  assert.equal(reason(), "Needs the API key");
  await done(`work/${X}`, "PATCH", { title: "Y" });
  assert.equal(reason(), "Needs the API key");
  await ok("leave_handoff", { id: X, summary: "Stuck", blockers: ["Waiting for Ana", "And the key"] });
  assert.equal(reason(), "Waiting for Ana");
  await ok("claim_work", { id: X });
  assert.equal(reason(), null);
  await done(`work/${X}/handoff`, "POST", { summary: "Stuck", blockers: ["Legal"] });
  assert.equal(reason(), "Legal");
  await done(`work/${X}`, "PATCH", { status: "next" });
  assert.equal(reason(), null);
  await done(`work/${X}`, "PATCH", { status: "blocked" });
  assert.equal(reason(), null);
  // Blockers in a handoff that leaves it active don't block it.
  await ok("leave_handoff", { id: X, summary: "Going on", status: "active", blockers: ["Slow"] });
  assert.equal(reason(), null);
  await ok("block_work", { id: X, reason: `${"x".repeat(199)}😀` });
  assert.equal(reason(), "x".repeat(199));
});

test("a drop looks tickets up by an index", async () => {
  const { all, db, column, row, fill, plansOf } = await setup();
  const { A, B } = await fill(["A", "B"]);
  all("UPDATE work_items SET place = ? WHERE id = ?", row(A).place, B);
  const [upper] = [A, B].sort();
  const steps = await plansOf(() => placeFor(db, column("next"), { after: upper }));
  assert.ok(steps.some(({ sql }) => /^update/i.test(sql)), "the column is numbered again");
  for (const { sql, plan } of steps) assert.deepEqual(scans(plan), [], sql);
});

const titles = (list: any[]) => list.map((item) => item.title);
const nextOf = (list: any[]) => titles(list.filter((item) => item.status === "next"));

test("open_project, the brief, get_now, list_work and home list Next in board order", async () => {
  const { fill, drop, nextLists } = await setup();
  const { oldest } = await fill(["newest", "middle", "oldest"]);
  await fill(["at work"], { status: "active" });
  await drop(oldest, {});
  for (const [name, list] of Object.entries(await nextLists())) assert.deepEqual(list, ["oldest", "newest", "middle"], name);
});

test("a team's Next columns are listed one after the other, as on its board", async () => {
  const { all, done, column, fill, addColumn, nextLists } = await setup();
  addColumn("col_later", "Later", "next", 9);
  // At the same position, so its id decides.
  addColumn("col_someday", "Someday", "next", 9);
  all("UPDATE board_columns SET hidden = 1 WHERE id = 'col_someday'");
  const { stale } = await fill(["n1", "stale", "n2"]);
  // The newer a ticket is, the higher its place.
  await fill(["l1", "l2"], { columnId: "col_later", status: undefined });
  await fill(["hidden"], { columnId: "col_someday", status: undefined });
  // A Worker from before columns moved it to Next, so it shows in the first Next column.
  all("UPDATE work_items SET column_id = ? WHERE id = ?", column("active"), stale);
  for (const [name, list] of Object.entries(await nextLists())) assert.deepEqual(list, ["n1", "stale", "n2", "l1", "l2", "hidden"], name);

  await done("columns/col_later", "PATCH", { position: 0 });
  for (const [name, list] of Object.entries(await nextLists())) assert.deepEqual(list, ["l1", "l2", "stale", "n1", "n2", "hidden"], name);
});

test("a repo's own team comes first, and without a repo the teams go by position", async () => {
  const { db, ok, done, column, read, fill, briefNext } = await setup();
  const design = await done("teams", "POST", { name: "Design" });
  await done("teams", "POST", { name: "Support" });
  const site = await done("repos", "POST", { name: "Site" });
  await done("repos/site", "PATCH", { team: "DES" });
  const { d2 } = await fill(["d1", "d2"], { team: "DES", repoId: site.id });
  await fill(["u1"], { team: "SUP", repoId: site.id });
  await fill(["s1", "s2"], { team: "SAM", repoId: site.id });
  await setPlace(db, await read(d2), (await placeFor(db, column("next", design.id), {})).places[0]);

  const own = ["d2", "d1", "s1", "s2", "u1"];
  const byPosition = ["s1", "s2", "d2", "d1", "u1"];
  assert.deepEqual(nextOf((await ok("open_project", { project: "site" })).work), own);
  assert.deepEqual(await briefNext("site"), own);
  assert.deepEqual(titles((await ok("list_work", { repo: "site", status: "next" })).work), own);
  assert.deepEqual(titles((await ok("list_work", { status: "next" })).work), byPosition);
  assert.deepEqual(titles((await ok("get_now", {})).next.work), byPosition);
  assert.deepEqual(titles((await done("home")).next), byPosition);
});

test("list_work without a status, or with another one, stays newest first", async () => {
  const { ok, all, fill } = await setup();
  await fill(["n1", "n2"]);
  await fill(["a1", "a2"], { status: "active" });
  await fill(["r1", "r2"], { status: "released" });
  // The opposite of the order they were changed in.
  all("UPDATE work_items SET place = updated_at");
  const list = async (args: Record<string, unknown>) => titles((await ok("list_work", args)).work);
  assert.deepEqual(await list({}), ["a1", "a2", "n1", "n2"]);
  assert.deepEqual(await list({ status: "active" }), ["a1", "a2"]);
  assert.deepEqual(await list({ status: "released" }), ["r1", "r2"]);
  assert.deepEqual(await list({ status: "next" }), ["n2", "n1"]);
});

test("list_work with a number keeps that ticket first, whatever its place", async () => {
  const { ok, row, fill } = await setup();
  const { low } = await fill(["SAM-1 again", "low"]);
  const query = `SAM-${row(low).number}`;
  assert.equal(query, "SAM-1");
  assert.deepEqual(titles((await ok("list_work", { status: "next", query })).work), ["low", "SAM-1 again"]);
});

test("a ticket without a place sorts for agents as it does in a query", async () => {
  const { db, all, first, workspace, fill } = await setup();
  const ids = Object.values(await fill(["A", "B", "C", "D", "E", "F"]));
  const at = (i: number, place: number | null, created: number) => all("UPDATE work_items SET place = ?, created_at = ? WHERE id = ?", place, created, ids[i]);
  at(0, null, 500);
  at(1, -500, 1);
  at(2, null, 500);
  at(3, -500.5, 2);
  at(4, null, 499);
  at(5, 0, 900);
  const inSql = (await db.select().from(workItems).orderBy(byPlace)).map((item) => item.id);
  const inCode = (await db.select().from(workItems)).sort(workOrder([{ id: first }], await columnsOf(db, workspace))).map((item) => item.id);
  assert.deepEqual(inCode, inSql);
  assert.deepEqual([inSql[0], ...inSql.slice(1, 4).sort(), ...inSql.slice(4)], [ids[3], ...[ids[0], ids[1], ids[2]].sort(), ids[4], ids[5]]);
});

test("active and blocked tickets come before Next, and those of no listed team last in it", () => {
  const ticket = (id: string, over: Record<string, unknown> = {}) => ({ id, status: "next", teamId: "t1", columnId: null, place: 0, createdAt: 1, updatedAt: 1, ...over });
  const found = [
    ticket("no team", { teamId: null, place: -9 }),
    ticket("gone", { teamId: "t9", place: -8 }),
    ticket("t2", { teamId: "t2", place: -7 }),
    ticket("t1 low", { place: 2 }),
    ticket("t1 top", { place: 1 }),
    ticket("built", { status: "built", updatedAt: 90 }),
    ticket("inbox", { status: "inbox", updatedAt: 91 }),
    ticket("blocked", { status: "blocked", updatedAt: 5 }),
    ticket("active", { status: "active", updatedAt: 6 }),
  ];
  const sorted = (own?: string | null) => [...found].reverse().sort(workOrder([{ id: "t1" }, { id: "t2" }], [], own)).map((item) => item.id);
  const [before, after] = [["active", "blocked"], ["no team", "gone", "inbox", "built"]];
  assert.deepEqual(sorted(), [...before, "t1 top", "t1 low", "t2", ...after]);
  assert.deepEqual(sorted("t2"), [...before, "t2", "t1 top", "t1 low", ...after]);
  // A repo whose team is gone.
  assert.deepEqual(sorted("t9"), sorted());
  assert.deepEqual(sorted(null), sorted());
});
